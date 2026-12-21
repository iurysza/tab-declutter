import type { TabGroupsPort } from '../../application/ports'
import type { OpenGroup, OpenTab } from '../../domain/groups'
import { err, ok } from '../../domain/result'
import type { GroupColor } from '../../domain/tabs'

function failure(message: string) { return err({ code: 'apply-failed' as const, message }) }
function nonEmpty(ids: readonly number[]): [number, ...number[]] {
  if (ids.length === 0) throw new Error('Expected at least one tab')
  return [...ids] as [number, ...number[]]
}
/** Tabs can close between reading the rail and acting on it, so drop the ones that are gone. */
async function surviving(ids: readonly number[]): Promise<number[]> {
  const values = await Promise.all(ids.map(async (id) => { try { await chrome.tabs.get(id); return id } catch { return undefined } }))
  return values.filter((id): id is number => id !== undefined)
}
function toOpenTab(tab: chrome.tabs.Tab): OpenTab | undefined {
  if (tab.id === undefined) return undefined
  return {
    id: tab.id,
    title: tab.title || tab.pendingUrl || tab.url || 'Untitled tab',
    url: tab.url || tab.pendingUrl || '',
    active: tab.active,
    ...(tab.favIconUrl ? { favIconUrl: tab.favIconUrl } : {}),
    ...(tab.lastAccessed !== undefined ? { lastAccessed: tab.lastAccessed } : {}),
  }
}

export const chromeTabGroups: TabGroupsPort = {
  async read() {
    try {
      const [tabs, groups] = await Promise.all([chrome.tabs.query({ windowType: 'normal' }), chrome.tabGroups.query({})])
      const ordered = [...tabs].sort((a, b) => a.windowId - b.windowId || a.index - b.index)
      const firstIndex = (groupId: number) => ordered.findIndex((tab) => tab.groupId === groupId)
      const open: OpenGroup[] = groups
        .map((group) => ({
          id: group.id,
          windowId: group.windowId,
          title: group.title ?? '',
          color: group.color as GroupColor,
          collapsed: group.collapsed,
          tabs: ordered.filter((tab) => tab.groupId === group.id).flatMap((tab) => toOpenTab(tab) ?? []),
        }))
        .filter((group) => group.tabs.length > 0)
        .sort((a, b) => firstIndex(a.id) - firstIndex(b.id))
      return ok(open)
    } catch { return failure('Could not read open tab groups') }
  },

  async focusTab(tabId) {
    try {
      const tab = await chrome.tabs.update(tabId, { active: true })
      if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true })
      return ok(undefined)
    } catch { return failure('That tab is no longer open') }
  },

  async closeTabs(tabIds) {
    try {
      const live = await surviving(tabIds)
      if (live.length) await chrome.tabs.remove(live)
      return ok(undefined)
    } catch { return failure('Tabs could not be closed') }
  },

  async ungroupTabs(tabIds) {
    try {
      const live = await surviving(tabIds)
      if (live.length) await chrome.tabs.ungroup(nonEmpty(live))
      return ok(undefined)
    } catch { return failure('Groups could not be ungrouped') }
  },

  async updateGroup(groupId, changes) {
    try {
      await chrome.tabGroups.update(groupId, { ...(changes.title !== undefined ? { title: changes.title } : {}), ...(changes.color ? { color: changes.color } : {}) })
      return ok(undefined)
    } catch { return failure('The group could not be changed') }
  },

  async moveTabsToGroup(groupId, tabIds) {
    try {
      const live = await surviving(tabIds)
      if (!live.length) return ok(undefined)
      // chrome.tabs.group cannot pull tabs across windows, so bring strays to the target window first.
      const { windowId } = await chrome.tabGroups.get(groupId)
      const tabs = await Promise.all(live.map((id) => chrome.tabs.get(id)))
      for (const tab of tabs) if (tab.windowId !== windowId) await chrome.tabs.move(tab.id!, { windowId, index: -1 })
      await chrome.tabs.group({ groupId, tabIds: nonEmpty(live) })
      return ok(undefined)
    } catch { return failure('Groups could not be merged') }
  },
}
