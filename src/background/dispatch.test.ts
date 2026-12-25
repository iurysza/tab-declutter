import { expect, it, vi } from 'vitest'
import { createDispatch } from './dispatch'
import type { AppPorts } from '../application/ports'
import { ok } from '../domain/result'

const ports: AppPorts = {
  workspace: { capture: vi.fn(async () => ok({ windowId: 1, tabs: [], groups: [] })), apply: vi.fn(async () => ok(undefined)), restore: vi.fn(async () => ok(undefined)) },
  groups: {
    read: vi.fn(async () => ok([])), focusTab: vi.fn(async () => ok(undefined)), closeTabs: vi.fn(async () => ok(undefined)),
    ungroupTabs: vi.fn(async () => ok(undefined)), updateGroup: vi.fn(async () => ok(undefined)), moveTabsToGroup: vi.fn(async () => ok(undefined)),
  },
  settings: { loadProvider: vi.fn(async () => undefined), loadCriteria: vi.fn(async () => []), loadSelectedCriterion: vi.fn(async () => 'project'), saveSelectedCriterion: vi.fn(async () => {}) },
  undo: { load: vi.fn(async () => undefined), save: vi.fn(async () => {}), clear: vi.fn(async () => {}) },
  permission: { contains: vi.fn(async () => true) },
  classifier: { classify: vi.fn(async () => ok({ groups: [] })) },
  clock: { now: () => 0 },
}

it('rejects malformed messages', async () => {
  const dispatch = createDispatch(ports)
  expect(await dispatch({ type: 'group-tabs', criterionId: '' })).toEqual({ ok: false, error: { code: 'invalid-request', message: 'Tab Declutter received an invalid request' } })
})

it('reports a saved provider as configured without sending its settings to the UI', async () => {
  const provider = { provider: 'openai', apiKey: 'fake-saved-key', model: 'fake-saved-model' }
  const dispatch = createDispatch({ ...ports, settings: { ...ports.settings, loadProvider: async () => provider } })
  for (const request of [{ type: 'get-popup-state' }, { type: 'get-rail-state', windowId: 1 }]) {
    const response = await dispatch(request)
    expect(response).toMatchObject({ ok: true, data: { configured: true } })
    expect(JSON.stringify(response)).not.toContain(provider.apiKey)
    expect(JSON.stringify(response)).not.toContain(provider.model)
  }
})

it('validates side panel requests before acting', async () => {
  const dispatch = createDispatch(ports)
  expect((await dispatch({ type: 'merge-groups', targetGroupId: 2, sourceGroupIds: [] })).ok).toBe(false)
  expect((await dispatch({ type: 'update-group', groupId: 2, color: 'magenta' })).ok).toBe(false)
  expect(await dispatch({ type: 'focus-tab', tabId: 3 })).toEqual({ ok: true, data: undefined })
  expect(ports.groups.focusTab).toHaveBeenCalledWith(3)
  const rail = await dispatch({ type: 'get-rail-state', windowId: 1 })
  expect(rail).toMatchObject({ ok: true, data: { windowId: 1, groups: [], clusters: [], windowCount: 0 } })
  expect(ports.groups.read).toHaveBeenCalledWith()
})
