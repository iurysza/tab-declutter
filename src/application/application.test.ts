import { describe, expect, it, vi } from 'vitest'
import { groupCurrentWindow } from './group-current-window'
import { undoLastGrouping } from './undo-last-grouping'
import { groupWithSavedLens } from './group-with-saved-lens'
import { getPopupState } from './get-popup-state'
import type { AppPorts, TabGroupsPort, UndoRecord } from './ports'
import type { OpenGroup } from '../domain/groups'
import { closeGroup, getRailState, mergeGroups, ungroupGroups, updateGroup } from './manage-groups'
import type { WindowSnapshot } from '../domain/tabs'
import { err, ok } from '../domain/result'

const snapshot: WindowSnapshot = { windowId: 1, groups: [], tabs: [
  { id: 1, windowId: 1, index: 0, title: 'Issue', url: 'https://example.com/1', pinned: false, groupId: -1 },
  { id: 2, windowId: 1, index: 1, title: 'Code', url: 'https://example.com/2', pinned: false, groupId: -1 },
] }

function fakeGroups(groups: readonly OpenGroup[] = []): TabGroupsPort {
  return {
    read: vi.fn(async () => ok(groups)),
    focusTab: vi.fn(async () => ok(undefined)),
    closeTabs: vi.fn(async () => ok(undefined)),
    ungroupTabs: vi.fn(async () => ok(undefined)),
    updateGroup: vi.fn(async () => ok(undefined)),
    moveTabsToGroup: vi.fn(async () => ok(undefined)),
  }
}

function makePorts(overrides: Partial<AppPorts> = {}): AppPorts & { undoValue?: UndoRecord } {
  const state: AppPorts & { undoValue?: UndoRecord } = {
    workspace: { capture: vi.fn(async () => ok(snapshot)), apply: vi.fn(async () => ok(undefined)), restore: vi.fn(async () => ok(undefined)) },
    groups: fakeGroups(),
    settings: { loadProvider: vi.fn(async () => ({ provider: 'openai', apiKey: 'test-key', model: 'test-model' })), loadCriteria: vi.fn(async () => []), loadSelectedCriterion: vi.fn(async () => 'project'), saveSelectedCriterion: vi.fn(async () => {}) },
    permission: { contains: vi.fn(async () => true) },
    clock: { now: () => 0 },
    classifier: { classify: vi.fn(async () => ok({ groups: [{ name: 'Ship feature', tabs: ['T1', 'T2'] }] })) },
    undo: {
      load: vi.fn(async () => state.undoValue),
      save: vi.fn(async (record) => { state.undoValue = record }),
      clear: vi.fn(async () => { state.undoValue = undefined }),
    },
    ...overrides,
  }
  return state
}

describe('application orchestration', () => {
  it('classifies before mutation, saves pending, then exposes undo', async () => {
    const ports = makePorts()
    expect(await groupCurrentWindow(ports, 'project')).toEqual(ok({ groupCount: 1, tabCount: 2 }))
    expect(ports.undoValue).toEqual({ phase: 'ready', snapshot })
    expect(ports.workspace.apply).toHaveBeenCalledOnce()
  })

  it('does not mutate for invalid settings, permission, or no useful groups', async () => {
    const unconfigured = makePorts({ settings: { ...makePorts().settings, loadProvider: vi.fn(async () => undefined) } })
    expect((await groupCurrentWindow(unconfigured, 'project')).ok).toBe(false)
    expect(unconfigured.workspace.apply).not.toHaveBeenCalled()
    const denied = makePorts({ permission: { contains: vi.fn(async () => false) } })
    expect((await groupCurrentWindow(denied, 'project')).ok).toBe(false)
    const empty = makePorts({ classifier: { classify: vi.fn(async () => ok({ groups: [] })) } })
    expect(await groupCurrentWindow(empty, 'project')).toEqual(ok({ groupCount: 0, tabCount: 0 }))
    expect(empty.workspace.apply).not.toHaveBeenCalled()
  })

  it('compensates after a partial apply failure', async () => {
    const ports = makePorts({ workspace: { capture: vi.fn(async () => ok(snapshot)), apply: vi.fn(async () => err({ code: 'apply-failed' as const, message: 'Tabs could not be grouped' })), restore: vi.fn(async () => ok(undefined)) } })
    expect((await groupCurrentWindow(ports, 'project')).ok).toBe(false)
    expect(ports.workspace.restore).toHaveBeenCalledWith(snapshot)
    expect(ports.undoValue).toBeUndefined()
  })

  it('retains recoverable pending state when compensation fails', async () => {
    const ports = makePorts({ workspace: { capture: vi.fn(async () => ok(snapshot)), apply: vi.fn(async () => err({ code: 'apply-failed' as const, message: 'Tabs could not be grouped' })), restore: vi.fn(async () => err({ code: 'apply-failed' as const, message: 'Restore failed' })) } })
    await groupCurrentWindow(ports, 'project')
    expect(ports.undoValue?.phase).toBe('pending')
  })

  it('restores and clears the latest undo only after success', async () => {
    const ports = makePorts(); ports.undoValue = { phase: 'ready', snapshot }
    expect(await undoLastGrouping(ports)).toEqual(ok(undefined))
    expect(ports.workspace.restore).toHaveBeenCalledWith(snapshot)
    expect(ports.undoValue).toBeUndefined()
  })
})

describe('keyboard shortcut', () => {
  it('groups with the lens saved from the popup', async () => {
    const ports = makePorts()
    vi.mocked(ports.settings.loadSelectedCriterion).mockResolvedValue('topic')
    await groupWithSavedLens(ports)
    expect(ports.classifier.classify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ prompt: expect.stringContaining('Grouping lens: Topic') }))
  })
})

describe('popup state', () => {
  it('reports the eligible tab count and keeps a valid saved lens', async () => {
    const ports = makePorts()
    vi.mocked(ports.settings.loadSelectedCriterion).mockResolvedValue('session')
    const state = await getPopupState(ports)
    expect(state).toMatchObject({ selectedCriterion: 'session', eligibleTabCount: 2, configured: true })
    expect(ports.settings.saveSelectedCriterion).not.toHaveBeenCalled()
  })

  it('falls back to Project when the saved lens was deleted', async () => {
    const ports = makePorts()
    vi.mocked(ports.settings.loadSelectedCriterion).mockResolvedValue('deleted-custom-lens')
    expect((await getPopupState(ports)).selectedCriterion).toBe('project')
    expect(ports.settings.saveSelectedCriterion).toHaveBeenCalledWith('project')
  })
})

describe('grouping reuses open groups', () => {
  it('sends existing group names to the model without new tab fields', async () => {
    const withGroups: WindowSnapshot = { ...snapshot, groups: [
      { id: 5, title: 'Manage email', color: 'blue', collapsed: false, tabIds: [1] },
      { id: 6, title: 'manage EMAIL', color: 'cyan', collapsed: false, tabIds: [] },
      { id: 7, title: '', color: 'grey', collapsed: false, tabIds: [] },
    ] }
    const ports = makePorts({ workspace: { capture: vi.fn(async () => ok(withGroups)), apply: vi.fn(async () => ok(undefined)), restore: vi.fn(async () => ok(undefined)) } })
    await groupCurrentWindow(ports, 'project')
    const prompt = vi.mocked(ports.classifier.classify).mock.calls[0][1].prompt
    expect(prompt).toContain('["Manage email"]')
    expect(prompt).not.toContain('lastUsed')
  })

  it('reads the window the side panel asks for', async () => {
    const ports = makePorts()
    await groupCurrentWindow(ports, 'project', 42)
    expect(ports.workspace.capture).toHaveBeenCalledWith(42)
  })
})

const now = 10 * 86_400_000
const railGroups: OpenGroup[] = [
  { id: 10, title: 'Manage email', color: 'blue', collapsed: false, tabs: [
    { id: 1, title: 'Inbox', url: 'https://mail.google.com/a', active: true, lastAccessed: now },
    { id: 2, title: 'Re: talk', url: 'https://mail.google.com/b', active: false },
  ] },
  { id: 11, title: 'Gmail inbox', color: 'red', collapsed: false, tabs: [
    { id: 3, title: 'Inbox (14)', url: 'https://mail.google.com/c', active: false, lastAccessed: now - 5 * 86_400_000 },
  ] },
]

describe('side panel use cases', () => {
  it('builds rail state with clusters, staleness, and the saved lens', async () => {
    const ports = makePorts({ groups: fakeGroups(railGroups), clock: { now: () => now } })
    const state = await getRailState(ports, 1)
    expect(state.ok && state.value).toMatchObject({
      windowId: 1, configured: true, lensId: 'project', lensName: 'Project',
      clusters: [{ groupIds: [10, 11], reason: 'Shared domain: mail.google.com', targetGroupId: 10 }],
    })
    expect(state.ok && state.value.groups.map((group) => group.stale)).toEqual([false, true])
  })

  it('merges a cluster into the target and makes it undoable', async () => {
    const ports = makePorts({ groups: fakeGroups(railGroups) })
    expect(await mergeGroups(ports, 1, 10, [10, 11])).toEqual(ok({ groupCount: 2, tabCount: 1 }))
    expect(ports.groups.moveTabsToGroup).toHaveBeenCalledWith(10, [3])
    expect(ports.undoValue).toEqual({ phase: 'ready', snapshot })
  })

  it('rolls back a failed merge and keeps the earlier undo', async () => {
    const groups = { ...fakeGroups(railGroups), moveTabsToGroup: vi.fn(async () => err({ code: 'apply-failed' as const, message: 'Groups could not be merged' })) }
    const ports = makePorts({ groups })
    const earlier: UndoRecord = { phase: 'ready', snapshot: { ...snapshot, windowId: 99 } }
    ports.undoValue = earlier
    expect((await mergeGroups(ports, 1, 10, [11])).ok).toBe(false)
    expect(ports.workspace.restore).toHaveBeenCalledWith(snapshot)
    expect(ports.undoValue).toEqual(earlier)
  })

  it('refuses to merge a group that is gone', async () => {
    const ports = makePorts({ groups: fakeGroups(railGroups) })
    expect((await mergeGroups(ports, 1, 99, [11])).ok).toBe(false)
    expect(ports.groups.moveTabsToGroup).not.toHaveBeenCalled()
  })

  it('ungroups one group or every group, undoably', async () => {
    const ports = makePorts({ groups: fakeGroups(railGroups) })
    expect(await ungroupGroups(ports, 1, [11])).toEqual(ok({ groupCount: 1 }))
    expect(ports.groups.ungroupTabs).toHaveBeenLastCalledWith([3])
    expect(await ungroupGroups(ports, 1)).toEqual(ok({ groupCount: 2 }))
    expect(ports.groups.ungroupTabs).toHaveBeenLastCalledWith([1, 2, 3])
    expect(ports.undoValue?.phase).toBe('ready')
  })

  it('closes every tab in a group', async () => {
    const ports = makePorts({ groups: fakeGroups(railGroups) })
    expect(await closeGroup(ports, 1, 10)).toEqual(ok({ tabCount: 2 }))
    expect(ports.groups.closeTabs).toHaveBeenCalledWith([1, 2])
  })

  it('trims renames and rejects blank names', async () => {
    const withGroup: WindowSnapshot = { ...snapshot, groups: [{ id: 10, title: 'Old', color: 'blue', collapsed: false, tabIds: [1] }] }
    const ports = makePorts({ workspace: { capture: vi.fn(async () => ok(withGroup)), apply: vi.fn(async () => ok(undefined)), restore: vi.fn(async () => ok(undefined)) } })
    expect((await updateGroup(ports, 1, 10, { title: '   ' })).ok).toBe(false)
    expect(await updateGroup(ports, 1, 10, { title: ' New name ', color: 'green' })).toEqual(ok(undefined))
    expect(ports.groups.updateGroup).toHaveBeenCalledWith(10, { title: 'New name', color: 'green' })
  })
})
