import type { ModelClassification, GroupingPlan } from '../domain/classification'
import type { CustomCriterion } from '../domain/criteria'
import type { AppError, Result } from '../domain/result'
import type { ProviderSettings } from '../domain/settings'
import type { OpenGroup } from '../domain/groups'
import type { GroupColor, WindowSnapshot } from '../domain/tabs'
import type { ClassificationPrompt } from '../domain/prompt'

/** One snapshot per window the change touched. A cross-window merge or Ungroup all can touch several. */
export type UndoSnapshots = readonly WindowSnapshot[]
export type UndoRecord =
  | { readonly phase: 'ready'; readonly snapshots: UndoSnapshots }
  | { readonly phase: 'pending'; readonly snapshots: UndoSnapshots; readonly previous?: { readonly phase: 'ready'; readonly snapshots: UndoSnapshots } }

export interface WorkspacePort {
  /** Reads the given window, or the current window when no ID is passed. */
  capture(windowId?: number): Promise<Result<WindowSnapshot, AppError>>
  apply(plan: GroupingPlan, snapshot: WindowSnapshot): Promise<Result<void, AppError>>
  /** Puts surviving tabs back in the snapshot's window, order, and groups, even if they moved to another window. */
  restore(snapshot: WindowSnapshot): Promise<Result<void, AppError>>
}
export interface GroupChanges { readonly title?: string; readonly color?: GroupColor }

/** Open tab groups in every window, and the direct edits the side panel makes to them. */
export interface TabGroupsPort {
  /** Every open group in every normal window, each window in strip order. */
  read(): Promise<Result<readonly OpenGroup[], AppError>>
  focusTab(tabId: number): Promise<Result<void, AppError>>
  closeTabs(tabIds: readonly number[]): Promise<Result<void, AppError>>
  ungroupTabs(tabIds: readonly number[]): Promise<Result<void, AppError>>
  updateGroup(groupId: number, changes: GroupChanges): Promise<Result<void, AppError>>
  /** Moves tabs to the end of an existing group, first moving tabs from other windows into its window. Chrome removes source groups that end up empty. */
  moveTabsToGroup(groupId: number, tabIds: readonly number[]): Promise<Result<void, AppError>>
}
export interface SettingsPort {
  loadProvider(): Promise<unknown>
  loadCriteria(): Promise<readonly CustomCriterion[]>
  loadSelectedCriterion(): Promise<string>
  saveSelectedCriterion(id: string): Promise<void>
}
export interface UndoPort {
  load(): Promise<UndoRecord | undefined>
  save(record: UndoRecord): Promise<void>
  clear(): Promise<void>
}
export interface PermissionPort { contains(settings: ProviderSettings): Promise<boolean> }
export interface ClassifierPort {
  classify(settings: ProviderSettings, prompt: ClassificationPrompt): Promise<Result<ModelClassification, AppError>>
}
export interface ClockPort { now(): number }
export interface AppPorts {
  readonly workspace: WorkspacePort
  readonly groups: TabGroupsPort
  readonly settings: SettingsPort
  readonly undo: UndoPort
  readonly permission: PermissionPort
  readonly classifier: ClassifierPort
  readonly clock: ClockPort
}
