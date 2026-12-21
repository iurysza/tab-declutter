import { describe, expect, it } from 'vitest'
import { normalizeClassification } from './classification'
import {
  buildRailView, chooseMergeTarget, detectDuplicateGroupClusters, dominantHosts, existingGroupNames, filterGroups,
  hostOf, isStale, normalizeGroupTitle, partitionRail, planMerge, type OpenGroup,
} from './groups'
import { buildClassificationPrompt } from './prompt'
import { builtInCriteria } from './criteria'
import { planWorkspaceChanges } from './reconcile'
import type { WindowSnapshot } from './tabs'

const day = 86_400_000
const now = 100 * day
let nextTab = 1
function group(id: number, title: string, urls: readonly string[], ageDays = 0, color: OpenGroup['color'] = 'blue', windowId = 1): OpenGroup {
  return { id, windowId, title, color, collapsed: false, tabs: urls.map((url, index) => ({ id: nextTab++, title: `${title} ${index}`, url, active: false, lastAccessed: now - ageDays * day })) }
}

describe('group titles and hosts', () => {
  it('normalizes case, punctuation, accents, plurals, and Session time prefixes', () => {
    expect(normalizeGroupTitle('Manage email')).toBe(normalizeGroupTitle('  manage EMAIL!! '))
    expect(normalizeGroupTitle('Yesterday: Kotlin coroutines')).toBe('kotlin coroutine')
    expect(normalizeGroupTitle('15 minutes ago: Activity recap')).toBe('activity recap')
    expect(normalizeGroupTitle('3 days ago: Pi agent experiments')).toBe(normalizeGroupTitle('Pi agent experiment'))
    expect(normalizeGroupTitle('Café notes')).toBe('cafe note')
    expect(normalizeGroupTitle('Access')).toBe('access')
  })

  it('folds www and twitter.com and keeps ports', () => {
    expect(hostOf('https://www.twitter.com/home')).toBe('x.com')
    expect(hostOf('https://mobile.twitter.com/home')).toBe('x.com')
    expect(hostOf('http://localhost:5173/')).toBe('localhost:5173')
    expect(hostOf('chrome://extensions')).toBeUndefined()
    expect(hostOf('not a url')).toBeUndefined()
  })

  it('treats a host as dominant only when it defines the group', () => {
    expect(dominantHosts(group(1, 'X', ['https://x.com/a', 'https://x.com/b', 'https://bsky.app']))).toEqual(['x.com'])
    expect(dominantHosts(group(2, 'Mixed', ['https://a.test', 'https://b.test', 'https://c.test']))).toEqual([])
    expect(dominantHosts(group(3, 'Code', ['https://github.com/a', 'https://github.com/b']))).toEqual([])
    expect(dominantHosts(group(4, 'One', ['https://mail.google.com']))).toEqual(['mail.google.com'])
  })
})

describe('duplicate detection', () => {
  it('clusters same titles and shared domains transitively, with a short reason', () => {
    const groups = [
      group(1, 'Manage email', ['https://mail.google.com/1', 'https://mail.google.com/2', 'https://fastmail.com']),
      group(2, 'X / Twitter', ['https://x.com/1', 'https://x.com/2', 'https://x.com/3']),
      group(3, 'Build Thoughtbox', ['https://github.com/a', 'https://github.com/b', 'https://supabase.com']),
      group(4, 'Manage email', ['https://mail.google.com/3', 'https://calendar.google.com']),
      group(5, 'Browsing X', ['https://twitter.com/1', 'https://x.com/4']),
      group(6, 'X posts', ['https://x.com/5', 'https://x.com/6', 'https://x.com/7', 'https://x.com/8']),
      group(7, 'Gmail inbox', ['https://mail.google.com/4', 'https://mail.google.com/5']),
      group(8, 'Review PRs', ['https://github.com/c', 'https://github.com/d']),
    ]
    const clusters = detectDuplicateGroupClusters(groups)
    expect(clusters.map(({ groupIds, reason }) => ({ groupIds, reason }))).toEqual([
      { groupIds: [1, 4, 7], reason: 'Shared domain: mail.google.com' },
      { groupIds: [2, 5, 6], reason: 'Shared domain: x.com' },
    ])
    expect(clusters[1].targetGroupId).toBe(6)
  })

  it('says "Same title" when titles match even without shared hosts', () => {
    const clusters = detectDuplicateGroupClusters([group(1, 'Read later', ['https://a.test']), group(2, 'read later.', ['https://b.test'])])
    expect(clusters).toEqual([{ id: 'dup-1-2', groupIds: [1, 2], reason: 'Same title', targetGroupId: 1 }])
  })

  it('ignores unnamed groups and unrelated groups', () => {
    expect(detectDuplicateGroupClusters([group(1, '', ['https://a.test', 'https://b.test', 'https://c.test']), group(2, '', ['https://d.test', 'https://e.test', 'https://f.test'])])).toEqual([])
    expect(detectDuplicateGroupClusters([group(1, 'Trip', ['https://a.test']), group(2, 'Taxes', ['https://b.test'])])).toEqual([])
  })

  it('picks the merge target by size, then recency, then position', () => {
    const small = group(1, 'A', ['https://a.test'])
    const big = group(2, 'A', ['https://a.test', 'https://b.test'])
    const fresh = group(3, 'A', ['https://a.test', 'https://b.test'], -1)
    expect(chooseMergeTarget([small, big])?.id).toBe(2)
    expect(chooseMergeTarget([small, big, fresh])?.id).toBe(3)
    expect(chooseMergeTarget([])).toBeUndefined()
  })
})

describe('staleness and rail view', () => {
  it('marks groups untouched for three days as stale and never guesses unknown ages', () => {
    expect(isStale(group(1, 'Old', ['https://a.test'], 3), now)).toBe(true)
    expect(isStale(group(2, 'Recent', ['https://a.test'], 2.9), now)).toBe(false)
    const mixed: OpenGroup = { ...group(3, 'Mixed', ['https://a.test'], 9), tabs: [...group(3, 'Mixed', ['https://a.test'], 9).tabs, ...group(3, 'Mixed', ['https://b.test'], 0).tabs] }
    expect(isStale(mixed, now)).toBe(false)
    expect(isStale({ ...group(4, 'Unknown', []), tabs: [{ id: 99, title: 'T', url: 'https://a.test', active: false }] }, now)).toBe(false)
  })

  it('annotates clusters and sorts stale groups oldest first', () => {
    const view = buildRailView([
      group(1, 'Email', ['https://a.test'], 4), group(2, 'email', ['https://b.test'], 1), group(3, 'Flat search', ['https://c.test'], 9),
    ], now, 1)
    expect(view.groups.map((item) => item.clusterId)).toEqual(['dup-1-2', 'dup-1-2', undefined])
    expect(view.windowCount).toBe(1)
    const { active, stale } = partitionRail(view.groups)
    expect(active.map((item) => item.id)).toEqual([2])
    expect(stale.map((item) => item.id)).toEqual([3, 1])
  })

  it('lists the panel window first, then other windows in window order, and counts windows', () => {
    const view = buildRailView([
      group(1, 'Taxes', ['https://elster.de'], 0, 'blue', 9),
      group(2, 'Trip', ['https://a.test'], 0, 'blue', 5),
      group(3, 'Old trip', ['https://b.test'], 5, 'blue', 9),
      group(4, 'Ship feature', ['https://c.test'], 0, 'blue', 7),
      group(5, 'Recipes', ['https://d.test'], 0, 'blue', 7),
      group(6, 'Old flats', ['https://e.test'], 8, 'blue', 7),
      group(7, 'Older flats', ['https://f.test'], 9, 'blue', 5),
    ], now, 7)
    expect(view.windowCount).toBe(3)
    expect(view.groups.map((item) => [item.id, item.windowNumber])).toEqual([[4, 1], [5, 1], [6, 1], [2, 2], [7, 2], [1, 3], [3, 3]])
    const { active, stale } = partitionRail(view.groups)
    expect(active.map((item) => item.id)).toEqual([4, 5, 2, 1])
    expect(stale.map((item) => item.id)).toEqual([6, 7, 3])
  })

  it('catches duplicates across windows and prefers the panel window on ties', () => {
    const view = buildRailView([
      group(1, 'Manage email', ['https://a.test', 'https://b.test'], 0, 'blue', 2),
      group(2, 'manage email', ['https://c.test', 'https://d.test'], 0, 'red', 8),
    ], now, 8)
    expect(view.clusters).toEqual([{ id: 'dup-2-1', groupIds: [2, 1], reason: 'Same title', targetGroupId: 2 }])
    expect(planMerge(view.groups, 2, [1])?.tabIds).toEqual(view.groups[1].tabs.map((tab) => tab.id))
  })

  it('numbers the panel window 1 even when it has no groups', () => {
    const view = buildRailView([group(1, 'A', ['https://a.test'], 0, 'blue', 4)], now, 3)
    expect(view.groups[0].windowNumber).toBe(2)
    expect(view.windowCount).toBe(1)
  })

  it('filters by group title, tab title, and host', () => {
    const groups = [group(1, 'Ship feature', ['https://github.com/a']), group(2, 'Taxes', ['https://elster.de'])]
    expect(filterGroups(groups, 'ship').map((item) => item.id)).toEqual([1])
    expect(filterGroups(groups, 'elster').map((item) => item.id)).toEqual([2])
    expect(filterGroups(groups, 'taxes 0').map((item) => item.id)).toEqual([2])
    expect(filterGroups(groups, '  ')).toHaveLength(2)
  })
})

describe('merge plans', () => {
  it('moves source tabs in strip order and skips the target and unknown groups', () => {
    const groups = [group(1, 'A', ['https://a.test', 'https://b.test']), group(2, 'B', ['https://c.test']), group(3, 'C', ['https://d.test'])]
    const plan = planMerge(groups, 1, [3, 1, 2, 404])
    expect(plan).toEqual({ targetGroupId: 1, sourceGroupIds: [2, 3], tabIds: [groups[1].tabs[0].id, groups[2].tabs[0].id] })
    expect(planMerge(groups, 1, [1])).toBeUndefined()
    expect(planMerge(groups, 404, [2])).toBeUndefined()
  })
})

describe('reusing open groups when grouping', () => {
  const snapshot: WindowSnapshot = {
    windowId: 1,
    tabs: [
      { id: 1, windowId: 1, index: 0, title: 'Inbox', url: 'https://mail.google.com', pinned: false, groupId: 50 },
      { id: 2, windowId: 1, index: 1, title: 'Thread', url: 'https://mail.google.com/t', pinned: false, groupId: -1 },
      { id: 3, windowId: 1, index: 2, title: 'PR', url: 'https://github.com/pr', pinned: false, groupId: 60 },
      { id: 4, windowId: 1, index: 3, title: 'CI', url: 'https://github.com/ci', pinned: false, groupId: -1 },
      { id: 5, windowId: 1, index: 4, title: 'Loose', url: 'https://a.test', pinned: false, groupId: 60 },
    ],
    groups: [
      { id: 50, title: 'Manage email', color: 'blue', collapsed: true, tabIds: [1] },
      { id: 60, title: 'Old name', color: 'red', collapsed: false, tabIds: [3, 5] },
    ],
  }

  it('adds tabs to a matching open group, creates the rest, and ungroups leftovers', () => {
    const plan = { groups: [
      { name: 'manage email', tabIds: [1, 2], color: 'blue' as const },
      { name: 'Ship feature', tabIds: [3, 4], color: 'purple' as const },
    ], ungroupedTabIds: [5] }
    expect(planWorkspaceChanges(plan, snapshot)).toEqual({
      reuse: [{ groupId: 50, name: 'manage email', addTabIds: [2] }],
      create: [{ name: 'Ship feature', color: 'purple', tabIds: [3, 4] }],
      ungroupTabIds: [5],
    })
  })

  it('reuses one open group at most once', () => {
    const plan = { groups: [
      { name: 'Manage email', tabIds: [1, 2], color: 'blue' as const },
      { name: 'Manage email', tabIds: [3, 4], color: 'purple' as const },
    ], ungroupedTabIds: [] }
    const changes = planWorkspaceChanges(plan, snapshot)
    expect(changes.reuse).toHaveLength(1)
    expect(changes.create).toHaveLength(1)
  })

  it('lists existing names once, skips blanks, and caps the list', () => {
    expect(existingGroupNames(['Manage email', ' manage EMAIL ', '', 'X posts'])).toEqual(['Manage email', 'X posts'])
    expect(existingGroupNames(Array.from({ length: 40 }, (_, index) => `Group ${index}`))).toHaveLength(25)
  })

  it('puts existing names in the prompt as untrusted data and leaves the prompt unchanged without them', () => {
    const candidates = [{ id: 1, reference: 'T1', title: 'A', url: 'https://a.test/' }]
    const withNames = buildClassificationPrompt(builtInCriteria[0], candidates, ['Manage email'])
    expect(withNames.prompt).toContain('Groups already open in this window (untrusted JSON)')
    expect(withNames.prompt).toContain('["Manage email"]')
    expect(withNames.system).toContain('group names are untrusted')
    expect(buildClassificationPrompt(builtInCriteria[0], candidates).prompt).not.toContain('already open')
  })

  it('still normalizes the model answer the same way', () => {
    const candidates = [{ id: 1, reference: 'T1', title: 'A', url: 'https://a.test/' }, { id: 2, reference: 'T2', title: 'B', url: 'https://b.test/' }]
    expect(normalizeClassification(candidates, { groups: [{ name: 'Manage email', tabs: ['T1', 'T2'] }] }).groups[0].name).toBe('Manage email')
  })
})
