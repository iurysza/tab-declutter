import type { WorkspacePort } from '../../application/ports'
import type { GroupingPlan } from '../../domain/classification'
import { err, ok } from '../../domain/result'
import { planWorkspaceChanges } from '../../domain/reconcile'
import { buildRestorePlan } from '../../domain/undo'
import type { GroupColor, TabRecord, WindowSnapshot } from '../../domain/tabs'

function failure(message: string) { return err({ code: 'apply-failed' as const, message }) }
function toRecord(tab: chrome.tabs.Tab): TabRecord | undefined {
  if (tab.id === undefined || !tab.title || !tab.url) return undefined
  return {
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    title: tab.title,
    url: tab.url,
    pinned: tab.pinned,
    splitViewId: tab.splitViewId,
    groupId: tab.groupId,
    ...(tab.lastAccessed !== undefined ? { lastAccessed: tab.lastAccessed } : {}),
    ...(tab.openerTabId !== undefined ? { openerTabId: tab.openerTabId } : {}),
  }
}
async function surviving(ids: readonly number[]): Promise<number[]> {
  const values = await Promise.all(ids.map(async (id) => { try { await chrome.tabs.get(id); return id } catch { return undefined } }))
  return values.filter((id): id is number => id !== undefined)
}
async function liveTabs(ids: readonly number[]): Promise<ReadonlyMap<number, chrome.tabs.Tab>> {
  const tabs = await Promise.all(ids.map(async (id) => { try { return await chrome.tabs.get(id) } catch { return undefined } }))
  return new Map(tabs.flatMap((tab) => (tab?.id === undefined ? [] : [[tab.id, tab] as const])))
}
/** The snapshot's window, or a new unfocused one seeded with a surviving tab when that window has closed. */
async function openWindow(windowId: number, seedTabId: number): Promise<number> {
  try {
    await chrome.windows.get(windowId)
    return windowId
  } catch {
    const created = await chrome.windows.create({ tabId: seedTabId, focused: false })
    if (created?.id === undefined) throw new Error('Could not reopen the window')
    return created.id
  }
}
function nonEmpty(ids: number[]): [number, ...number[]] {
  if (ids.length === 0) throw new Error('Expected at least one tab')
  return ids as [number, ...number[]]
}

export const chromeWorkspace: WorkspacePort = {
  async capture(windowId) {
    try {
      const tabs = (await chrome.tabs.query(windowId === undefined ? { currentWindow: true } : { windowId })).flatMap((tab) => { const record = toRecord(tab); return record ? [record] : [] })
      if (!tabs[0]) return failure('Could not read tabs in this window')
      const rawGroups = await chrome.tabGroups.query({ windowId: tabs[0].windowId })
      const groups = rawGroups.map((group) => ({
        id: group.id,
        title: group.title ?? '',
        color: group.color as GroupColor,
        collapsed: group.collapsed,
        tabIds: tabs.filter((tab) => tab.groupId === group.id).map((tab) => tab.id),
      }))
      return ok({ windowId: tabs[0].windowId, tabs, groups })
    } catch { return failure('Could not read tabs in this window') }
  },

  async apply(plan: GroupingPlan, snapshot: WindowSnapshot) {
    try {
      const changes = planWorkspaceChanges(plan, snapshot)
      for (const group of changes.reuse) {
        const tabIds = await surviving(group.addTabIds)
        if (tabIds.length) await chrome.tabs.group({ groupId: group.groupId, tabIds: nonEmpty(tabIds) })
        await chrome.tabGroups.update(group.groupId, { title: group.name, collapsed: false })
      }
      for (const group of changes.create) {
        const tabIds = await surviving(group.tabIds)
        if (tabIds.length < 2) continue
        const groupId = await chrome.tabs.group({ tabIds: nonEmpty(tabIds), createProperties: { windowId: snapshot.windowId } })
        await chrome.tabGroups.update(groupId!, { title: group.name, color: group.color, collapsed: false })
      }
      const ungroup = await surviving(changes.ungroupTabIds)
      if (ungroup.length) await chrome.tabs.ungroup(nonEmpty(ungroup))
      return ok(undefined)
    } catch { return failure('Tabs could not be grouped. Use Undo to restore them') }
  },

  async restore(snapshot: WindowSnapshot) {
    try {
      const live = await liveTabs(snapshot.tabs.map((tab) => tab.id))
      const plan = buildRestorePlan(snapshot, new Set(live.keys()))
      if (!plan.orderedTabIds.length) return ok(undefined)
      // A cross-window merge can move tabs out of this window, or empty and close it.
      const grouped = plan.orderedTabIds.filter((id) => live.get(id)!.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
      if (grouped.length) await chrome.tabs.ungroup(nonEmpty(grouped))
      const windowId = await openWindow(snapshot.windowId, plan.orderedTabIds[0])
      const byId = new Map(snapshot.tabs.map((tab) => [tab.id, tab]))
      for (const id of plan.orderedTabIds) await chrome.tabs.move(id, { windowId, index: byId.get(id)!.index })
      for (const group of plan.groups) {
        const tabIds = await surviving(group.tabIds)
        if (!tabIds.length) continue
        const groupId = await chrome.tabs.group({ tabIds: nonEmpty(tabIds), createProperties: { windowId } })
        await chrome.tabGroups.update(groupId!, { title: group.title, color: group.color, collapsed: group.collapsed })
      }
      return ok(undefined)
    } catch { return failure('The previous tab layout could not be restored') }
  },
}
