import type { GroupingPlan } from './classification'
import { normalizeGroupTitle } from './groups'
import type { GroupColor, WindowSnapshot } from './tabs'

/** Adds tabs to an open group whose title matches a planned group, instead of creating a duplicate. */
export interface ReusedGroup {
  readonly groupId: number
  readonly name: string
  /** Planned tabs that are not in the group yet. */
  readonly addTabIds: readonly number[]
}

export interface NewGroup {
  readonly name: string
  readonly color: GroupColor
  readonly tabIds: readonly number[]
}

/**
 * The tab-strip changes for one grouping, in the order they must run:
 * fill reused groups first so they never empty out, then create new groups,
 * then ungroup leftover tabs. Chrome removes groups that end up empty.
 */
export interface WorkspaceChanges {
  readonly reuse: readonly ReusedGroup[]
  readonly create: readonly NewGroup[]
  readonly ungroupTabIds: readonly number[]
}

export function planWorkspaceChanges(plan: GroupingPlan, snapshot: WindowSnapshot): WorkspaceChanges {
  const groupOf = new Map(snapshot.tabs.map((tab) => [tab.id, tab.groupId]))
  const used = new Set<number>()
  const reuse: ReusedGroup[] = []
  const create: NewGroup[] = []
  for (const group of plan.groups) {
    const key = normalizeGroupTitle(group.name)
    const overlap = (id: number) => group.tabIds.filter((tabId) => groupOf.get(tabId) === id).length
    const match = snapshot.groups
      .filter((existing) => !used.has(existing.id) && key !== '' && normalizeGroupTitle(existing.title) === key)
      .sort((a, b) => overlap(b.id) - overlap(a.id))[0]
    if (!match) {
      create.push({ name: group.name, color: group.color, tabIds: group.tabIds })
      continue
    }
    used.add(match.id)
    reuse.push({ groupId: match.id, name: group.name, addTabIds: group.tabIds.filter((id) => groupOf.get(id) !== match.id) })
  }
  const ungroupTabIds = plan.ungroupedTabIds.filter((id) => {
    const groupId = groupOf.get(id)
    return groupId !== undefined && groupId !== -1
  })
  return { reuse, create, ungroupTabIds }
}
