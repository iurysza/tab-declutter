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

it('rejects malformed messages and never serializes provider settings', async () => {
  const dispatch = createDispatch(ports)
  expect(await dispatch({ type: 'group-tabs', criterionId: '' })).toEqual({ ok: false, error: { code: 'invalid-request', message: 'Tab Declutter received an invalid request' } })
  const state = JSON.stringify(await dispatch({ type: 'get-popup-state' }))
  expect(state).not.toContain('apiKey')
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
  expect(JSON.stringify(rail)).not.toContain('apiKey')
})
