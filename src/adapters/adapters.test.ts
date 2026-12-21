import { describe, expect, it, vi } from 'vitest'
import { safeProviderError } from './ai/ai-sdk-classifier'
import { removeProviderPermission, requestProviderPermission } from './chrome/chrome-permissions'
import { chromeTabGroups } from './chrome/chrome-tab-groups'
import { chromeWorkspace } from './chrome/chrome-workspace'
import { chromeUndo, saveOptionsData } from './chrome/chrome-storage'
import type { ProviderSettings } from '../domain/settings'

const settings: ProviderSettings = { provider: 'openai-compatible', apiKey: 'test-key', model: 'local', baseUrl: 'http://localhost:11434/v1' }

describe('edge adapters', () => {
  it('requests only the configured provider origin', async () => {
    const request = vi.fn(async () => true)
    vi.stubGlobal('chrome', { permissions: { request } })
    expect(await requestProviderPermission(settings)).toBe(true)
    expect(request).toHaveBeenCalledWith({ origins: ['http://localhost:11434/*'] })
  })

  it('removes a previously granted provider origin', async () => {
    const remove = vi.fn(async () => true)
    vi.stubGlobal('chrome', { permissions: { remove } })
    expect(await removeProviderPermission('https://api.openai.com/*')).toBe(true)
    expect(remove).toHaveBeenCalledWith({ origins: ['https://api.openai.com/*'] })
  })

  it('translates provider failures without leaking dependency messages', () => {
    expect(safeProviderError({ statusCode: 401, message: 'test-key leaked' })).toEqual({ code: 'provider-auth', message: 'Check the provider API key' })
    expect(safeProviderError({ statusCode: 429 })).toEqual({ code: 'provider-rate-limit', message: 'The provider is busy. Try again shortly' })
  })

  it('keeps settings local and crash recovery in session storage', async () => {
    const localSet = vi.fn(async () => {})
    const sessionSet = vi.fn(async () => {})
    vi.stubGlobal('chrome', { storage: { local: { set: localSet }, session: { set: sessionSet } } })
    await saveOptionsData(settings, [])
    await chromeUndo.save({ phase: 'ready', snapshots: [{ windowId: 1, tabs: [], groups: [] }] })
    expect(localSet).toHaveBeenCalledWith(expect.objectContaining({ providerSettings: settings, customCriteria: [] }))
    expect(sessionSet).toHaveBeenCalledWith(expect.objectContaining({ undoRecord: expect.objectContaining({ phase: 'ready' }) }))
  })

  it('captures, groups, names, and restores through Chrome APIs in order', async () => {
    const tabs = [
      { id: 1, windowId: 5, index: 0, title: 'A', url: 'https://a.test', pinned: false, groupId: -1 },
      { id: 2, windowId: 5, index: 1, title: 'B', url: 'https://b.test', pinned: false, groupId: -1 },
    ]
    const query = vi.fn(async () => tabs)
    const group = vi.fn(async () => 7)
    const ungroup = vi.fn(async () => {})
    const move = vi.fn(async () => {})
    const update = vi.fn(async () => {})
    vi.stubGlobal('chrome', {
      tabs: { query, get: vi.fn(async (id) => tabs.find((tab) => tab.id === id)), group, ungroup, move },
      tabGroups: { TAB_GROUP_ID_NONE: -1, query: vi.fn(async () => []), update },
      windows: { get: vi.fn(async (id) => ({ id })) },
    })
    const captured = await chromeWorkspace.capture()
    expect(captured.ok).toBe(true)
    if (!captured.ok) return
    await chromeWorkspace.apply({ groups: [{ name: 'Work', tabIds: [1, 2], color: 'blue' }], ungroupedTabIds: [] }, captured.value)
    expect(group).toHaveBeenCalledWith({ tabIds: [1, 2], createProperties: { windowId: 5 } })
    expect(update).toHaveBeenCalledWith(7, { title: 'Work', color: 'blue', collapsed: false })
    await chromeWorkspace.restore(captured.value)
    expect(move).toHaveBeenCalledTimes(2)
    expect(move).toHaveBeenCalledWith(1, { windowId: 5, index: 0 })
  })

  it('restores tabs into a new window when a cross-window merge closed theirs', async () => {
    const live = new Map([[1, { id: 1, windowId: 8, groupId: 40 }], [2, { id: 2, windowId: 8, groupId: 40 }]])
    const move = vi.fn(async () => {})
    const create = vi.fn(async () => ({ id: 12 }))
    const ungroup = vi.fn(async () => {})
    const group = vi.fn(async () => 70)
    vi.stubGlobal('chrome', {
      tabs: { get: vi.fn(async (id: number) => { if (!live.has(id)) throw new Error('gone'); return live.get(id) }), move, ungroup, group },
      tabGroups: { TAB_GROUP_ID_NONE: -1, update: vi.fn(async () => {}) },
      windows: { get: vi.fn(async () => { throw new Error('closed') }), create },
    })
    const snapshot = { windowId: 5, groups: [{ id: 30, title: 'Taxes', color: 'blue' as const, collapsed: false, tabIds: [1, 2] }], tabs: [
      { id: 1, windowId: 5, index: 0, title: 'A', url: 'https://a.test', pinned: false, groupId: 30 },
      { id: 2, windowId: 5, index: 1, title: 'B', url: 'https://b.test', pinned: false, groupId: 30 },
    ] }
    expect((await chromeWorkspace.restore(snapshot)).ok).toBe(true)
    expect(ungroup).toHaveBeenCalledWith([1, 2])
    expect(create).toHaveBeenCalledWith({ tabId: 1, focused: false })
    expect(move).toHaveBeenCalledWith(2, { windowId: 12, index: 1 })
    expect(group).toHaveBeenCalledWith({ tabIds: [1, 2], createProperties: { windowId: 12 } })
  })

  it('reads groups from every window in window and strip order', async () => {
    const query = vi.fn(async () => [
      { id: 3, windowId: 9, index: 0, title: 'C', url: 'https://c.test', active: true, groupId: 90 },
      { id: 1, windowId: 2, index: 1, title: 'A', url: 'https://a.test', active: false, groupId: 20 },
      { id: 2, windowId: 2, index: 0, title: 'B', url: 'https://b.test', active: true, groupId: 21 },
    ])
    const groupQuery = vi.fn(async () => [
      { id: 90, windowId: 9, title: 'Nine', color: 'red', collapsed: false },
      { id: 20, windowId: 2, title: 'Two A', color: 'blue', collapsed: false },
      { id: 21, windowId: 2, title: 'Two B', color: 'green', collapsed: true },
    ])
    vi.stubGlobal('chrome', { tabs: { query }, tabGroups: { query: groupQuery } })
    const read = await chromeTabGroups.read()
    expect(query).toHaveBeenCalledWith({ windowType: 'normal' })
    expect(groupQuery).toHaveBeenCalledWith({})
    expect(read.ok && read.value.map((item) => [item.id, item.windowId])).toEqual([[21, 2], [20, 2], [90, 9]])
  })

  it('moves tabs from other windows into the target group window before grouping', async () => {
    const tabs = new Map([[4, { id: 4, windowId: 2 }], [5, { id: 5, windowId: 9 }]])
    const calls: string[] = []
    const move = vi.fn(async (id: number) => { calls.push(`move ${id}`) })
    const group = vi.fn(async () => { calls.push('group') })
    vi.stubGlobal('chrome', {
      tabs: { get: vi.fn(async (id: number) => tabs.get(id)), move, group },
      tabGroups: { get: vi.fn(async () => ({ id: 20, windowId: 2 })) },
    })
    expect((await chromeTabGroups.moveTabsToGroup(20, [4, 5])).ok).toBe(true)
    expect(move).toHaveBeenCalledWith(5, { windowId: 2, index: -1 })
    expect(move).toHaveBeenCalledTimes(1)
    expect(group).toHaveBeenCalledWith({ groupId: 20, tabIds: [4, 5] })
    expect(calls).toEqual(['move 5', 'group'])
  })
})
