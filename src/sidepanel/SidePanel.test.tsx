import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type { RailState } from '../application/manage-groups'
import type { RuntimeRequest, RuntimeResponse } from '../application/runtime-messages'
import { buildRailView, type OpenGroup } from '../domain/groups'
import type { SidePanelApi } from './client'
import { SidePanel } from './SidePanel'

const day = 86_400_000
const now = 50 * day
const groups: OpenGroup[] = [
  { id: 1, windowId: 7, title: 'Manage email', color: 'blue', collapsed: false, tabs: [
    { id: 11, title: 'Inbox (14) - Gmail', url: 'https://mail.google.com/mail/u/0', active: true, lastAccessed: now },
    { id: 12, title: 'Re: talk slot', url: 'https://mail.google.com/mail/u/1', active: false, lastAccessed: now },
  ] },
  { id: 2, windowId: 7, title: 'Ship feature', color: 'green', collapsed: false, tabs: [
    { id: 21, title: 'PR #12', url: 'https://github.com/a/b/pull/12', active: false, lastAccessed: now },
    { id: 22, title: 'CI run', url: 'https://github.com/a/b/actions', active: false, lastAccessed: now },
  ] },
  { id: 3, windowId: 7, title: 'Gmail inbox', color: 'red', collapsed: false, tabs: [
    { id: 31, title: 'Search: invoice', url: 'https://mail.google.com/mail/u/2', active: false, lastAccessed: now - 4 * day },
    { id: 32, title: 'Starred', url: 'https://mail.google.com/mail/u/3', active: false, lastAccessed: now - 4 * day },
  ] },
  { id: 4, windowId: 7, title: 'Flat search', color: 'grey', collapsed: false, tabs: [
    { id: 41, title: 'Wohnung', url: 'https://immobilienscout24.de/x', active: false, lastAccessed: now - 9 * day },
  ] },
]

function state(input: readonly OpenGroup[] = groups, extra: Partial<RailState> = {}): RailState {
  return { windowId: 7, configured: true, canUndo: false, lensId: 'project', lensName: 'Project', ...buildRailView(input, now, 7), ...extra }
}

function api(initial: RailState = state(), reply: (request: RuntimeRequest) => RuntimeResponse = () => ({ ok: true })): SidePanelApi & { send: ReturnType<typeof vi.fn>; emit: () => void } {
  let listener: (() => void) | undefined
  const send = vi.fn(async (request: RuntimeRequest): Promise<RuntimeResponse> => (request.type === 'get-rail-state' ? { ok: true, data: initial } : reply(request)))
  return {
    send,
    getWindowId: vi.fn(async () => 7),
    subscribe: vi.fn((onChange: () => void) => { listener = onChange; return () => { listener = undefined } }),
    openOptions: vi.fn(async () => {}),
    emit: () => listener?.(),
  }
}

it('shows counts, a duplicates cluster, and active and stale sections', async () => {
  render(<SidePanel api={api()} now={() => now} />)
  expect(await screen.findByText('4 open groups, 7 tabs')).toBeInTheDocument()
  const cluster = screen.getByRole('region', { name: 'Duplicate groups: Shared domain: mail.google.com' })
  expect(within(cluster).getByRole('button', { name: 'Manage email, 2 tabs' })).toBeInTheDocument()
  expect(within(cluster).getByRole('button', { name: 'Gmail inbox, 2 tabs' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Active/ })).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('button', { name: /Stale, 3\+ days/ })).toBeInTheDocument()
  expect(screen.getAllByText('Duplicate')).toHaveLength(2)
})

it('merges a duplicate cluster into its target and offers undo', async () => {
  const client = api(state(), (request) => (request.type === 'merge-groups' ? { ok: true, data: { groupCount: 2, tabCount: 2 } } : { ok: true }))
  render(<SidePanel api={client} now={() => now} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Merge cluster' }))
  expect(client.send).toHaveBeenCalledWith({ type: 'merge-groups', targetGroupId: 1, sourceGroupIds: [3] })
  expect(await screen.findByText('Merged 2 groups into "Manage email"')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(client.send).toHaveBeenCalledWith({ type: 'undo' })
})

it('peeks into a group to jump to, close, and rename tabs', async () => {
  const client = api()
  render(<SidePanel api={client} now={() => now} />)
  const active = (await screen.findByRole('button', { name: /Active/ })).parentElement!
  await userEvent.click(within(active).getByRole('button', { name: 'Ship feature, 2 tabs' }))
  const peek = screen.getByRole('region', { name: 'Ship feature tabs' })
  expect(within(peek).getByText('2 tabs, used just now')).toBeInTheDocument()
  await userEvent.click(within(peek).getByRole('button', { name: /^PR #12/ }))
  expect(client.send).toHaveBeenCalledWith({ type: 'focus-tab', tabId: 21 })
  await userEvent.click(within(peek).getByRole('button', { name: 'Close CI run' }))
  expect(client.send).toHaveBeenCalledWith({ type: 'close-tabs', tabIds: [22] })
  await userEvent.click(within(peek).getByRole('button', { name: 'Rename group' }))
  const name = within(peek).getByRole('textbox', { name: 'Group name' })
  await userEvent.clear(name)
  await userEvent.type(name, 'Ship login fix{Enter}')
  expect(client.send).toHaveBeenCalledWith({ type: 'update-group', groupId: 2, title: 'Ship login fix' })
})

it('merges one group into another from the peek card', async () => {
  const client = api()
  render(<SidePanel api={client} now={() => now} />)
  const active = (await screen.findByRole('button', { name: /Active/ })).parentElement!
  await userEvent.click(within(active).getByRole('button', { name: 'Ship feature, 2 tabs' }))
  const peek = screen.getByRole('region', { name: 'Ship feature tabs' })
  await userEvent.click(within(peek).getByRole('button', { name: 'Merge into…' }))
  await userEvent.click(within(peek).getByRole('button', { name: /^Flat search/ }))
  expect(client.send).toHaveBeenCalledWith({ type: 'merge-groups', targetGroupId: 4, sourceGroupIds: [2] })
})

it('declutters with the saved lens, ungroups all, and closes groups', async () => {
  const client = api(state(), (request) => (request.type === 'group-tabs' ? { ok: true, data: { groupCount: 3, tabCount: 9 } } : { ok: true, data: { groupCount: 4, tabCount: 2 } }))
  render(<SidePanel api={client} now={() => now} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Declutter · Project' }))
  expect(client.send).toHaveBeenCalledWith({ type: 'group-tabs', criterionId: 'project', windowId: 7 })
  expect(await screen.findByText('Made 3 groups from 9 tabs')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Ungroup all' }))
  expect(client.send).toHaveBeenCalledWith({ type: 'ungroup-groups' })
  await userEvent.click(screen.getByRole('button', { name: 'Close Flat search' }))
  expect(client.send).toHaveBeenCalledWith({ type: 'close-group', groupId: 4 })
})

it('filters groups by tab host and shows an empty state', async () => {
  render(<SidePanel api={api()} now={() => now} />)
  await userEvent.type(await screen.findByRole('searchbox', { name: 'Filter groups and tabs' }), 'immobilien')
  expect(screen.getByRole('button', { name: 'Flat search, 1 tab' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Ship feature, 2 tabs' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Merge cluster' })).not.toBeInTheDocument()
})

it('shows a clear empty state and refreshes when tabs change', async () => {
  const client = api(state([]))
  render(<SidePanel api={client} now={() => now} />)
  expect(await screen.findByText('No open tab groups')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Ungroup all' })).toBeDisabled()
  const reads = client.send.mock.calls.filter(([request]) => request.type === 'get-rail-state').length
  client.emit()
  await vi.waitFor(() => expect(client.send.mock.calls.filter(([request]) => request.type === 'get-rail-state').length).toBe(reads + 1))
})

it('sends an unconfigured user to settings instead of decluttering', async () => {
  const client = api(state(groups, { configured: false }))
  render(<SidePanel api={client} now={() => now} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Set up Declutter' }))
  expect(client.openOptions).toHaveBeenCalled()
  expect(client.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'group-tabs' }))
})

it('shows errors in the toast', async () => {
  const client = api(state(), () => ({ ok: false, error: { code: 'apply-failed', message: 'Groups could not be merged' } }))
  render(<SidePanel api={client} now={() => now} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Merge cluster' }))
  expect(await screen.findByRole('status')).toHaveTextContent('Groups could not be merged')
})

it('lists groups from every window, badges other windows, and counts windows', async () => {
  const elsewhere: OpenGroup[] = [...groups, { id: 5, windowId: 3, title: 'Taxes', color: 'orange', collapsed: false, tabs: [
    { id: 51, title: 'Elster', url: 'https://elster.de/x', active: false, lastAccessed: now },
  ] }, { id: 6, windowId: 9, title: 'manage email', color: 'cyan', collapsed: false, tabs: [
    { id: 61, title: 'Drafts', url: 'https://fastmail.com/d', active: false, lastAccessed: now },
  ] }]
  const client = api(state(elsewhere))
  render(<SidePanel api={client} now={() => now} />)
  expect(await screen.findByText('6 open groups, 9 tabs · 3 windows')).toBeInTheDocument()
  const active = screen.getByRole('button', { name: /Active/ }).parentElement!
  expect(within(active).getAllByRole('button', { name: /tabs?(, Window \d)?$/ }).map((item) => item.getAttribute('aria-label'))).toEqual([
    'Manage email, 2 tabs', 'Ship feature, 2 tabs', 'Taxes, 1 tab, Window 2', 'manage email, 1 tab, Window 3',
  ])
  const cluster = screen.getByRole('region', { name: 'Duplicate groups: Shared domain: mail.google.com' })
  expect(within(cluster).getByRole('button', { name: 'manage email, 1 tab, Window 3' })).toBeInTheDocument()
  await userEvent.click(within(active).getByRole('button', { name: 'Taxes, 1 tab, Window 2' }))
  const peek = screen.getByRole('region', { name: 'Taxes tabs' })
  expect(within(peek).getByText(/Opening a tab switches to that window/)).toBeInTheDocument()
  await userEvent.click(within(peek).getByRole('button', { name: /^Elster/ }))
  expect(client.send).toHaveBeenCalledWith({ type: 'focus-tab', tabId: 51 })
  await userEvent.click(within(peek).getByRole('button', { name: 'Ungroup' }))
  expect(client.send).toHaveBeenCalledWith({ type: 'ungroup-groups', groupIds: [5] })
})

it('keeps Declutter on the panel window while merging across windows', async () => {
  const elsewhere: OpenGroup[] = [{ ...groups[1] }, { id: 8, windowId: 4, title: 'Ship feature', color: 'pink', collapsed: false, tabs: [
    { id: 81, title: 'Spec', url: 'https://a.test/spec', active: false, lastAccessed: now },
  ] }]
  const client = api(state(elsewhere), (request) => (request.type === 'merge-groups' ? { ok: true, data: { groupCount: 2, tabCount: 1 } } : { ok: true, data: { groupCount: 0, tabCount: 0 } }))
  render(<SidePanel api={client} now={() => now} />)
  expect(await screen.findByText('2 open groups, 3 tabs · 2 windows')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Merge cluster' }))
  expect(client.send).toHaveBeenCalledWith({ type: 'merge-groups', targetGroupId: 2, sourceGroupIds: [8] })
  await userEvent.click(screen.getByRole('button', { name: 'Declutter · Project' }))
  expect(client.send).toHaveBeenCalledWith({ type: 'group-tabs', criterionId: 'project', windowId: 7 })
})
