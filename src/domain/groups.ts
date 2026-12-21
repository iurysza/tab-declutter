import type { GroupColor } from './tabs'

/** A tab inside an open Chrome tab group, as the side panel shows it. */
export interface OpenTab {
  readonly id: number
  readonly title: string
  readonly url: string
  readonly favIconUrl?: string
  /** Milliseconds since epoch when the tab was last active. */
  readonly lastAccessed?: number
  readonly active: boolean
}

/** An open tab group, with its tabs in strip order. */
export interface OpenGroup {
  readonly id: number
  /** Chrome window that holds the group. */
  readonly windowId: number
  readonly title: string
  readonly color: GroupColor
  readonly collapsed: boolean
  readonly tabs: readonly OpenTab[]
}

/** Two or more open groups that look like the same thing and are worth merging. */
export interface DuplicateCluster {
  readonly id: string
  /** Group IDs in rail order: the panel window first, then strip order. */
  readonly groupIds: readonly number[]
  /** Short human reason such as "Same title" or "Shared domain: x.com". */
  readonly reason: string
  /** The group that survives a one-click merge. */
  readonly targetGroupId: number
}

export interface RailGroup extends OpenGroup {
  /** Most recent lastAccessed of any tab in the group, when Chrome reports one. */
  readonly lastUsed?: number
  readonly stale: boolean
  readonly clusterId?: string
  /** 1 for the panel's own window, then 2, 3, … for other windows in window order. */
  readonly windowNumber: number
}

export interface RailView {
  /** Groups ordered by window: the panel's window first, then other windows in window order, each in strip order. */
  readonly groups: readonly RailGroup[]
  readonly clusters: readonly DuplicateCluster[]
  /** Distinct windows that hold at least one open group. */
  readonly windowCount: number
}

export interface MergePlan {
  readonly targetGroupId: number
  readonly sourceGroupIds: readonly number[]
  /** Tabs to move into the target, in rail order. Never includes tabs already in the target. */
  readonly tabIds: readonly number[]
}

const day = 86_400_000
export const staleAfterMs = 3 * day

const sessionPrefix = /^(just now|earlier today|today|yesterday|this week|last week|last month|\d+\s*(min|mins|minutes?|h|hrs?|hours?|days?|weeks?|months?)\s+ago)\s*:\s*/

/**
 * Comparable form of a group title: case, accents, punctuation, and Session-lens
 * time prefixes ("Yesterday:", "15 minutes ago:") do not make two groups different.
 */
export function normalizeGroupTitle(title: string): string {
  const folded = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
  const words = folded.replace(sessionPrefix, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ')
  return words.map((word) => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word)).join(' ')
}

const hostAliases: readonly (readonly [string, string])[] = [['twitter.com', 'x.com']]

/**
 * Hosts that hold many unrelated projects. Two groups full of GitHub or Google Docs
 * tabs are usually different work, so sharing one of these never makes groups alike.
 */
const workspaceHosts = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'docs.google.com', 'drive.google.com', 'notion.so', 'figma.com', 'localhost', '127.0.0.1', '[::1]'])

function isWorkspaceHost(host: string): boolean {
  return workspaceHosts.has(host.replace(/:\d+$/, ''))
}

/** Host (with port) of an http(s) URL, without "www." and with known aliases folded. */
export function hostOf(raw: string): string | undefined {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    const host = url.host.toLowerCase().replace(/^www\./, '')
    const alias = hostAliases.find(([from]) => host === from || host.endsWith(`.${from}`))
    return alias ? alias[1] : host
  } catch {
    return undefined
  }
}

/**
 * Hosts that define a group: at least half of its tabs, and at least two tabs
 * unless the group has a single tab. One shared GitHub tab never makes two groups alike.
 */
export function dominantHosts(group: OpenGroup): readonly string[] {
  const counts = new Map<string, number>()
  for (const tab of group.tabs) {
    const host = hostOf(tab.url)
    if (host) counts.set(host, (counts.get(host) ?? 0) + 1)
  }
  const total = group.tabs.length
  return [...counts]
    .filter(([host, count]) => !isWorkspaceHost(host) && count * 2 >= total && (count >= 2 || total === 1))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([host]) => host)
}

export function groupLastUsed(group: OpenGroup): number | undefined {
  const times = group.tabs.flatMap((tab) => (tab.lastAccessed === undefined ? [] : [tab.lastAccessed]))
  return times.length ? Math.max(...times) : undefined
}

/** A group is stale when none of its tabs was used in the last three days. Unknown age is never stale. */
export function isStale(group: OpenGroup, now: number): boolean {
  const lastUsed = groupLastUsed(group)
  return lastUsed !== undefined && now - lastUsed >= staleAfterMs
}

/** Survivor of a merge: most tabs, then most recently used, then first in rail order. */
export function chooseMergeTarget(groups: readonly OpenGroup[]): OpenGroup | undefined {
  return groups.reduce<OpenGroup | undefined>((best, group) => {
    if (!best) return group
    if (group.tabs.length !== best.tabs.length) return group.tabs.length > best.tabs.length ? group : best
    return (groupLastUsed(group) ?? 0) > (groupLastUsed(best) ?? 0) ? group : best
  }, undefined)
}

function find(parent: number[], index: number): number {
  let root = index
  while (parent[root] !== root) root = parent[root]
  return root
}

function clusterReason(members: readonly OpenGroup[], hostsById: ReadonlyMap<number, readonly string[]>): string {
  const titles = new Set(members.map((group) => normalizeGroupTitle(group.title)))
  if (titles.size === 1) return 'Same title'
  const counts = new Map<string, number>()
  for (const group of members) for (const host of hostsById.get(group.id) ?? []) counts.set(host, (counts.get(host) ?? 0) + 1)
  const shared = [...counts].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]
  // Clusters only form through titles or hosts, so a cluster without a shared host matched on titles.
  return shared ? `Shared domain: ${shared[0]}` : 'Same title'
}

/**
 * Finds open groups that look like the same thing: the same normalized title, or
 * a shared dominant host. Matches are transitive, so "Manage email", "Manage email",
 * and "Gmail inbox" form one cluster.
 */
export function detectDuplicateGroupClusters(groups: readonly OpenGroup[]): readonly DuplicateCluster[] {
  const titles = groups.map((group) => normalizeGroupTitle(group.title))
  const hosts = groups.map(dominantHosts)
  const parent = groups.map((_, index) => index)
  for (let a = 0; a < groups.length; a += 1) {
    for (let b = a + 1; b < groups.length; b += 1) {
      const sameTitle = titles[a] !== '' && titles[a] === titles[b]
      const sharedHost = hosts[a].some((host) => hosts[b].includes(host))
      if (sameTitle || sharedHost) parent[find(parent, b)] = find(parent, a)
    }
  }
  const members = new Map<number, OpenGroup[]>()
  groups.forEach((group, index) => {
    const root = find(parent, index)
    members.set(root, [...(members.get(root) ?? []), group])
  })
  const hostsById = new Map(groups.map((group, index) => [group.id, hosts[index]]))
  return [...members.values()]
    .filter((cluster) => cluster.length >= 2)
    .map((cluster) => ({
      id: `dup-${cluster.map((group) => group.id).join('-')}`,
      groupIds: cluster.map((group) => group.id),
      reason: clusterReason(cluster, hostsById),
      targetGroupId: chooseMergeTarget(cluster)!.id,
    }))
}

/**
 * Window numbers for the rail: the panel's window is 1, other windows follow in
 * ascending Chrome window ID, which is the order Chrome opened them.
 */
export function windowNumbers(groups: readonly OpenGroup[], currentWindowId: number): ReadonlyMap<number, number> {
  const others = [...new Set(groups.map((group) => group.windowId))].filter((id) => id !== currentWindowId).sort((a, b) => a - b)
  return new Map([[currentWindowId, 1], ...others.map((id, index) => [id, index + 2] as const)])
}

/** Everything the rail needs to know about each open group, across all windows, derived without Chrome. */
export function buildRailView(groups: readonly OpenGroup[], now: number, currentWindowId: number): RailView {
  const numbers = windowNumbers(groups, currentWindowId)
  const numberOf = (group: OpenGroup) => numbers.get(group.windowId)!
  // Stable sort keeps strip order inside a window, and makes merge ties prefer the panel's window.
  const ordered = [...groups].sort((a, b) => numberOf(a) - numberOf(b))
  const clusters = detectDuplicateGroupClusters(ordered)
  const clusterByGroup = new Map(clusters.flatMap((cluster) => cluster.groupIds.map((id) => [id, cluster.id] as const)))
  return {
    clusters,
    windowCount: new Set(groups.map((group) => group.windowId)).size,
    groups: ordered.map((group) => {
      const lastUsed = groupLastUsed(group)
      const clusterId = clusterByGroup.get(group.id)
      return { ...group, ...(lastUsed !== undefined ? { lastUsed } : {}), stale: isStale(group, now), ...(clusterId ? { clusterId } : {}), windowNumber: numberOf(group) }
    }),
  }
}

/** Both sections list the panel's window first, then other windows. Inside a window, active groups keep strip order and stale groups list the oldest first. */
export function partitionRail(groups: readonly RailGroup[]): { readonly active: readonly RailGroup[]; readonly stale: readonly RailGroup[] } {
  const byWindow = (a: RailGroup, b: RailGroup) => a.windowNumber - b.windowNumber
  return {
    active: groups.filter((group) => !group.stale).sort(byWindow),
    stale: groups.filter((group) => group.stale).sort((a, b) => byWindow(a, b) || (a.lastUsed ?? 0) - (b.lastUsed ?? 0)),
  }
}

/** Plans moving every tab from the source groups into the target. Undefined when there is nothing to merge. */
export function planMerge(groups: readonly OpenGroup[], targetGroupId: number, sourceGroupIds: readonly number[]): MergePlan | undefined {
  if (!groups.some((group) => group.id === targetGroupId)) return undefined
  const sources = groups.filter((group) => group.id !== targetGroupId && sourceGroupIds.includes(group.id))
  const tabIds = sources.flatMap((group) => group.tabs.map((tab) => tab.id))
  if (!tabIds.length) return undefined
  return { targetGroupId, sourceGroupIds: sources.map((group) => group.id), tabIds }
}

/** Matches a search query against group titles, tab titles, and tab hosts. Every word must match. */
export function filterGroups<T extends OpenGroup>(groups: readonly T[], query: string): readonly T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return groups
  return groups.filter((group) => {
    const haystack = [group.title, ...group.tabs.flatMap((tab) => [tab.title, hostOf(tab.url) ?? ''])].join(' ').toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

/** Distinct, non-empty open group titles, so the model can reuse a name instead of inventing a near-duplicate. */
export function existingGroupNames(titles: readonly string[], limit = 25): readonly string[] {
  const seen = new Set<string>()
  const names: string[] = []
  for (const raw of titles) {
    const title = raw.trim()
    const key = normalizeGroupTitle(title)
    if (!key || seen.has(key)) continue
    seen.add(key)
    names.push(title)
    if (names.length === limit) break
  }
  return names
}
