import { getCriterion } from '../domain/criteria'
import { buildRailView, planMerge, type RailView } from '../domain/groups'
import { err, ok, type AppError, type Result } from '../domain/result'
import { parseProviderSettings } from '../domain/settings'
import type { AppPorts, GroupChanges } from './ports'
import { runUndoableChange } from './undoable-change'

export interface RailState extends RailView {
  readonly windowId: number
  readonly configured: boolean
  readonly canUndo: boolean
  readonly lensId: string
  readonly lensName: string
}

function noSuchGroup(): Result<never, AppError> {
  return err({ code: 'invalid-request', message: 'That group is no longer open' })
}

export async function getRailState(ports: AppPorts, windowId: number): Promise<Result<RailState, AppError>> {
  const groups = await ports.groups.read(windowId)
  if (!groups.ok) return groups
  const lensId = await ports.settings.loadSelectedCriterion()
  const lens = getCriterion(lensId, await ports.settings.loadCriteria()) ?? getCriterion('project', [])!
  return ok({
    windowId,
    ...buildRailView(groups.value, ports.clock.now()),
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

export async function closeGroup(ports: AppPorts, windowId: number, groupId: number): Promise<Result<{ readonly tabCount: number }, AppError>> {
  const groups = await ports.groups.read(windowId)
  if (!groups.ok) return groups
  const group = groups.value.find((item) => item.id === groupId)
  if (!group) return noSuchGroup()
  const closed = await ports.groups.closeTabs(group.tabs.map((tab) => tab.id))
  return closed.ok ? ok({ tabCount: group.tabs.length }) : closed
}

/** Ungroups the given groups, or every group in the window when none are given. Undoable. */
export async function ungroupGroups(ports: AppPorts, windowId: number, groupIds?: readonly number[]): Promise<Result<{ readonly groupCount: number }, AppError>> {
  const snapshot = await ports.workspace.capture(windowId)
  if (!snapshot.ok) return snapshot
  const groups = await ports.groups.read(windowId)
  if (!groups.ok) return groups
  const targets = groupIds ? groups.value.filter((group) => groupIds.includes(group.id)) : groups.value
  if (!targets.length) return groupIds ? noSuchGroup() : ok({ groupCount: 0 })
  const tabIds = targets.flatMap((group) => group.tabs.map((tab) => tab.id))
  const done = await runUndoableChange(ports, snapshot.value, () => ports.groups.ungroupTabs(tabIds))
  return done.ok ? ok({ groupCount: targets.length }) : done
}

/** Renames or recolors a group. Undoable. */
export async function updateGroup(ports: AppPorts, windowId: number, groupId: number, changes: GroupChanges): Promise<Result<void, AppError>> {
  const title = changes.title?.trim()
  if (changes.title !== undefined && !title) return err({ code: 'invalid-request', message: 'Give the group a name' })
  const snapshot = await ports.workspace.capture(windowId)
  if (!snapshot.ok) return snapshot
  if (!snapshot.value.groups.some((group) => group.id === groupId)) return noSuchGroup()
  return runUndoableChange(ports, snapshot.value, () => ports.groups.updateGroup(groupId, { ...(title ? { title } : {}), ...(changes.color ? { color: changes.color } : {}) }))
}

/** Moves every tab from the source groups into the target group. Undoable. */
export async function mergeGroups(
  ports: AppPorts,
  windowId: number,
  targetGroupId: number,
  sourceGroupIds: readonly number[],
): Promise<Result<{ readonly groupCount: number; readonly tabCount: number }, AppError>> {
  const groups = await ports.groups.read(windowId)
  if (!groups.ok) return groups
  const plan = planMerge(groups.value, targetGroupId, sourceGroupIds)
  if (!plan) return noSuchGroup()
  const snapshot = await ports.workspace.capture(windowId)
  if (!snapshot.ok) return snapshot
  const done = await runUndoableChange(ports, snapshot.value, () => ports.groups.moveTabsToGroup(plan.targetGroupId, plan.tabIds))
  return done.ok ? ok({ groupCount: plan.sourceGroupIds.length + 1, tabCount: plan.tabIds.length }) : done
}
