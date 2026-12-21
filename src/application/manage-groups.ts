import { getCriterion } from '../domain/criteria'
import { buildRailView, planMerge, type OpenGroup, type RailView } from '../domain/groups'
import { err, ok, type AppError, type Result } from '../domain/result'
import { parseProviderSettings } from '../domain/settings'
import type { WindowSnapshot } from '../domain/tabs'
import type { AppPorts, GroupChanges } from './ports'
import { runUndoableChange } from './undoable-change'

export interface RailState extends RailView {
  /** The panel's own window. Declutter groups only this window; the list covers every window. */
  readonly windowId: number
  readonly configured: boolean
  readonly canUndo: boolean
  readonly lensId: string
  readonly lensName: string
}

function noSuchGroup(): Result<never, AppError> {
  return err({ code: 'invalid-request', message: 'That group is no longer open' })
}

/** Snapshots each window the change touches, so Undo can put every one back. */
async function captureWindows(ports: AppPorts, groups: readonly OpenGroup[]): Promise<Result<readonly WindowSnapshot[], AppError>> {
  const snapshots: WindowSnapshot[] = []
  for (const windowId of new Set(groups.map((group) => group.windowId))) {
    const snapshot = await ports.workspace.capture(windowId)
    if (!snapshot.ok) return snapshot
    snapshots.push(snapshot.value)
  }
  return ok(snapshots)
}

export async function getRailState(ports: AppPorts, currentWindowId: number): Promise<Result<RailState, AppError>> {
  const groups = await ports.groups.read()
  if (!groups.ok) return groups
  const lensId = await ports.settings.loadSelectedCriterion()
  const lens = getCriterion(lensId, await ports.settings.loadCriteria()) ?? getCriterion('project', [])!
  return ok({
    windowId: currentWindowId,
    ...buildRailView(groups.value, ports.clock.now(), currentWindowId),
    configured: parseProviderSettings(await ports.settings.loadProvider()).ok,
    canUndo: (await ports.undo.load()) !== undefined,
    lensId: lens.id,
    lensName: lens.name,
  })
}

export function focusTab(ports: AppPorts, tabId: number): Promise<Result<void, AppError>> {
  return ports.groups.focusTab(tabId)
}

/** Closing is not undoable: Undo skips closed tabs. Chrome's own "Reopen closed tab" still works. */
export function closeTabs(ports: AppPorts, tabIds: readonly number[]): Promise<Result<void, AppError>> {
  return ports.groups.closeTabs(tabIds)
}

export async function closeGroup(ports: AppPorts, groupId: number): Promise<Result<{ readonly tabCount: number }, AppError>> {
  const groups = await ports.groups.read()
  if (!groups.ok) return groups
  const group = groups.value.find((item) => item.id === groupId)
  if (!group) return noSuchGroup()
  const closed = await ports.groups.closeTabs(group.tabs.map((tab) => tab.id))
  return closed.ok ? ok({ tabCount: group.tabs.length }) : closed
}

/** Ungroups the given groups in any window, or every open group in every window when none are given. Undoable. */
export async function ungroupGroups(ports: AppPorts, groupIds?: readonly number[]): Promise<Result<{ readonly groupCount: number }, AppError>> {
  const groups = await ports.groups.read()
  if (!groups.ok) return groups
  const targets = groupIds ? groups.value.filter((group) => groupIds.includes(group.id)) : groups.value
  if (!targets.length) return groupIds ? noSuchGroup() : ok({ groupCount: 0 })
  const snapshots = await captureWindows(ports, targets)
  if (!snapshots.ok) return snapshots
  const tabIds = targets.flatMap((group) => group.tabs.map((tab) => tab.id))
  const done = await runUndoableChange(ports, snapshots.value, () => ports.groups.ungroupTabs(tabIds))
  return done.ok ? ok({ groupCount: targets.length }) : done
}

/** Renames or recolors a group in any window. Undoable. */
export async function updateGroup(ports: AppPorts, groupId: number, changes: GroupChanges): Promise<Result<void, AppError>> {
  const title = changes.title?.trim()
  if (changes.title !== undefined && !title) return err({ code: 'invalid-request', message: 'Give the group a name' })
  const groups = await ports.groups.read()
  if (!groups.ok) return groups
  const group = groups.value.find((item) => item.id === groupId)
  if (!group) return noSuchGroup()
  const snapshots = await captureWindows(ports, [group])
  if (!snapshots.ok) return snapshots
  return runUndoableChange(ports, snapshots.value, () => ports.groups.updateGroup(groupId, { ...(title ? { title } : {}), ...(changes.color ? { color: changes.color } : {}) }))
}

/**
 * Moves every tab from the source groups into the target group, pulling tabs from
 * other windows into the target's window. Undoable: Undo snapshots every window involved.
 */
export async function mergeGroups(
  ports: AppPorts,
  targetGroupId: number,
  sourceGroupIds: readonly number[],
): Promise<Result<{ readonly groupCount: number; readonly tabCount: number }, AppError>> {
  const groups = await ports.groups.read()
  if (!groups.ok) return groups
  const plan = planMerge(groups.value, targetGroupId, sourceGroupIds)
  if (!plan) return noSuchGroup()
  const involved = groups.value.filter((group) => group.id === plan.targetGroupId || plan.sourceGroupIds.includes(group.id))
  const snapshots = await captureWindows(ports, involved)
  if (!snapshots.ok) return snapshots
  const done = await runUndoableChange(ports, snapshots.value, () => ports.groups.moveTabsToGroup(plan.targetGroupId, plan.tabIds))
  return done.ok ? ok({ groupCount: plan.sourceGroupIds.length + 1, tabCount: plan.tabIds.length }) : done
}
