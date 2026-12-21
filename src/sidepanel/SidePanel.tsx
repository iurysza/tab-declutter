import { AppWindow, ChevronRight, CircleAlert, Copy, LoaderCircle, Merge, Palette, Pencil, Search, Settings, Sparkles, Undo2, Ungroup, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { GroupingOutcome } from '../application/group-current-window'
import type { RailState } from '../application/manage-groups'
import type { RuntimeRequest } from '../application/runtime-messages'
import { filterGroups, hostOf, partitionRail, type DuplicateCluster, type OpenTab, type RailGroup } from '../domain/groups'
import type { GroupColor } from '../domain/tabs'
import { BrandMark } from '../ui/components/Brand'
import { plural } from '../ui/plural'
import { sidePanelClient, type SidePanelApi } from './client'
import '../ui/theme.css'
import './sidepanel.css'

type SectionKey = 'duplicates' | 'active' | 'stale'
type Toast = { readonly id: number; readonly text: string; readonly tone: 'info' | 'error'; readonly canUndo: boolean }
/** The open peek card, and which list it sits under, since a duplicate group shows in two places. */
type Peek = { readonly groupId: number; readonly place: 'cluster' | 'list' }

const groupColors: readonly GroupColor[] = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']
const toastMs = 5200

function groupName(group: { readonly title: string }): string {
  return group.title.trim() || 'Unnamed group'
}

/** "Window 2" for groups outside the panel's window, so a click that switches windows is never a surprise. */
function windowLabel(group: RailGroup): string | undefined {
  return group.windowNumber > 1 ? `Window ${group.windowNumber}` : undefined
}

function railSummary(rail: RailState, tabCount: number): string {
  const base = `${plural(rail.groups.length, 'open group')}, ${plural(tabCount, 'tab')}`
  return rail.windowCount > 1 ? `${base} · ${plural(rail.windowCount, 'window')}` : base
}

function ageText(lastUsed: number | undefined, now: number): string | undefined {
  if (lastUsed === undefined) return undefined
  const minutes = Math.max(0, now - lastUsed) / 60_000
  if (minutes < 2) return 'used just now'
  if (minutes < 60) return `used ${Math.round(minutes)} min ago`
  if (minutes < 24 * 60) return `used ${Math.round(minutes / 60)} h ago`
  if (minutes < 48 * 60) return 'used yesterday'
  const days = Math.round(minutes / (24 * 60))
  return days >= 14 ? `used ${Math.round(days / 7)} weeks ago` : `used ${days} days ago`
}

export function SidePanel({ api = sidePanelClient, now = () => Date.now() }: { readonly api?: SidePanelApi; readonly now?: () => number }) {
  const [rail, setRail] = useState<RailState>()
  const [loadError, setLoadError] = useState<string>()
  const [query, setQuery] = useState('')
  const [closed, setClosed] = useState<ReadonlySet<SectionKey>>(new Set())
  const [peek, setPeek] = useState<Peek>()
  const [toast, setToast] = useState<Toast>()
  const [busy, setBusy] = useState<'declutter' | 'action'>()
  const windowId = useRef<number>(undefined)
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const refresh = useCallback(async () => {
    if (windowId.current === undefined) return
    const response = await api.send({ type: 'get-rail-state', windowId: windowId.current })
    if (!response.ok) return setLoadError(response.error.message)
    setLoadError(undefined)
    setRail(response.data as RailState)
  }, [api])

  useEffect(() => {
    let active = true
    void api.getWindowId().then((id) => { if (active) { windowId.current = id; void refresh() } })
    const unsubscribe = api.subscribe(() => { void refresh() })
    return () => { active = false; unsubscribe(); clearTimeout(toastTimer.current) }
  }, [api, refresh])

  useEffect(() => {
    if (peek && rail && !rail.groups.some((group) => group.id === peek.groupId)) setPeek(undefined)
  }, [rail, peek])

  const notify = (text: string, tone: Toast['tone'] = 'info', canUndo = false) => {
    clearTimeout(toastTimer.current)
    setToast({ id: Date.now(), text, tone, canUndo })
    toastTimer.current = setTimeout(() => setToast(undefined), toastMs)
  }

  /** Sends one change, then shows its outcome. `describe` turns the reply into the toast text. */
  const act = async (request: RuntimeRequest, describe: (data: unknown) => string, canUndo: boolean) => {
    setBusy('action')
    const response = await api.send(request)
    setBusy(undefined)
    if (!response.ok) notify(response.error.message, 'error')
    else notify(describe(response.data), 'info', canUndo)
    await refresh()
  }

  const undo = async () => {
    setBusy('action')
    const response = await api.send({ type: 'undo' })
    setBusy(undefined)
    notify(response.ok ? 'Undone. Tabs are back where they were.' : response.error.message, response.ok ? 'info' : 'error')
    await refresh()
  }

  const declutter = async () => {
    if (!rail) return
    if (!rail.configured) return void api.openOptions()
    setBusy('declutter')
    const response = await api.send({ type: 'group-tabs', criterionId: rail.lensId, windowId: rail.windowId })
    setBusy(undefined)
    if (!response.ok) notify(response.error.message, 'error')
    else {
      const { groupCount, tabCount } = response.data as GroupingOutcome
      notify(groupCount ? `Made ${plural(groupCount, 'group')} from ${plural(tabCount, 'tab')}` : 'No clear groups found. Nothing changed.', 'info', groupCount > 0)
    }
    await refresh()
  }

  const byId = new Map(rail?.groups.map((group) => [group.id, group]))
  const actions: GroupActions = {
    focusTab: (tab) => void api.send({ type: 'focus-tab', tabId: tab.id }).then((response) => { if (!response.ok) notify(response.error.message, 'error') }),
    closeTab: (tab) => void act({ type: 'close-tabs', tabIds: [tab.id] }, () => `Closed "${tab.title}"`, false),
    closeGroup: (group) => {
      setPeek(undefined)
      void act({ type: 'close-group', groupId: group.id }, () => `Closed "${groupName(group)}" and its ${plural(group.tabs.length, 'tab')}`, false)
    },
    ungroup: (group) => {
      setPeek(undefined)
      void act({ type: 'ungroup-groups', groupIds: [group.id] }, () => `Ungrouped "${groupName(group)}"`, true)
    },
    rename: (group, title) => void act({ type: 'update-group', groupId: group.id, title }, () => `Renamed to "${title.trim()}"`, true),
    recolor: (group, color) => void act({ type: 'update-group', groupId: group.id, color }, () => `Recolored "${groupName(group)}"`, true),
    mergeInto: (source, target) => {
      setPeek({ groupId: target.id, place: 'list' })
      void act({ type: 'merge-groups', targetGroupId: target.id, sourceGroupIds: [source.id] }, () => `Merged "${groupName(source)}" into "${groupName(target)}"`, true)
    },
    mergeCluster: (cluster) => {
      const target = byId.get(cluster.targetGroupId)
      if (!target) return
      setPeek(undefined)
      void act(
        { type: 'merge-groups', targetGroupId: cluster.targetGroupId, sourceGroupIds: cluster.groupIds.filter((id) => id !== cluster.targetGroupId) },
        () => `Merged ${cluster.groupIds.length} groups into "${groupName(target)}"`,
        true,
      )
    },
  }

  const ungroupAll = () => {
    if (!rail?.groups.length) return
    setPeek(undefined)
    void act({ type: 'ungroup-groups' }, () => `Ungrouped ${plural(rail.groups.length, 'group')}`, true)
  }

  const togglePeek = (groupId: number, place: Peek['place']) =>
    setPeek((current) => (current?.groupId === groupId && current.place === place ? undefined : { groupId, place }))
  const toggleSection = (key: SectionKey) => {
    setPeek(undefined)
    setClosed((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    if (peek) setPeek(undefined)
    else if (query) setQuery('')
  }

  const visible = rail ? filterGroups(rail.groups, query) : []
  const visibleIds = new Set(visible.map((group) => group.id))
  const { active, stale } = partitionRail(visible)
  const clusters = (rail?.clusters ?? []).filter((cluster) => cluster.groupIds.some((id) => visibleIds.has(id)))
  const tabCount = rail?.groups.reduce((total, group) => total + group.tabs.length, 0) ?? 0
  const disabled = busy !== undefined

  const renderPill = (group: RailGroup, place: Peek['place']) => {
    const open = peek?.groupId === group.id && peek.place === place
    return (
      <div key={`${place}-${group.id}`} className="pill-slot">
        <GroupPill group={group} open={open} duplicate={group.clusterId !== undefined && place === 'list'} disabled={disabled}
          onToggle={() => togglePeek(group.id, place)} onUngroup={() => actions.ungroup(group)} onClose={() => actions.closeGroup(group)} />
        {open && (
          <PeekCard group={group} now={now()} groups={rail!.groups} cluster={rail!.clusters.find((cluster) => cluster.id === group.clusterId)}
            disabled={disabled} actions={actions} onDismiss={() => setPeek(undefined)} />
        )}
      </div>
    )
  }

  return (
    <main className="rail" onKeyDown={onKeyDown}>
      <header className="rail-head">
        <BrandMark size={20} />
        <strong>Tab Declutter</strong>
        {rail?.canUndo && (
          <button className="icon-button" onClick={() => void undo()} disabled={disabled} aria-label="Undo last change" title="Undo last change">
            <Undo2 size={15} strokeWidth={1.75} />
          </button>
        )}
        <button className="icon-button" onClick={() => void api.openOptions()} aria-label="Settings" title="Settings">
          <Settings size={15} strokeWidth={1.75} />
        </button>
      </header>

      <div className="rail-tools">
        <p className="rail-summary num" aria-live="polite">
          {rail ? railSummary(rail, tabCount) : 'Reading tab groups…'}
        </p>
        <label className="search">
          <Search size={14} strokeWidth={1.75} aria-hidden="true" />
          <input className="search-input" type="search" placeholder="Filter groups and tabs" value={query} onChange={(event) => { setQuery(event.target.value); setPeek(undefined) }} aria-label="Filter groups and tabs" />
        </label>
        <div className="rail-actions">
          <button className="button button-primary button-small grow" onClick={() => void declutter()} disabled={!rail || disabled}
            title={rail?.configured ? `Group this window with the ${rail.lensName} lens` : 'Add a provider in Settings first'}>
            {busy === 'declutter' ? <LoaderCircle size={14} className="spinner" aria-hidden="true" /> : <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />}
            {busy === 'declutter' ? 'Decluttering…' : rail?.configured === false ? 'Set up Declutter' : `Declutter${rail ? ` · ${rail.lensName}` : ''}`}
          </button>
          <button className="button button-secondary button-small" onClick={ungroupAll} disabled={!rail?.groups.length || disabled}
            title={rail && rail.windowCount > 1 ? 'Ungroup every group in every window' : 'Ungroup every group'}>
            <Ungroup size={14} strokeWidth={1.75} aria-hidden="true" />
            Ungroup all
          </button>
        </div>
      </div>

      <div className="rail-list">
        {loadError && <p role="alert" className="notice notice-error"><CircleAlert size={15} aria-hidden="true" />{loadError}</p>}

        {clusters.length > 0 && (
          <Section title="Duplicates" count={clusters.length} open={!closed.has('duplicates')} onToggle={() => toggleSection('duplicates')} tone="warn">
            {clusters.map((cluster) => (
              <section key={cluster.id} className="cluster" aria-label={`Duplicate groups: ${cluster.reason}`}>
                <div className="cluster-head">
                  <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span className="ell">{cluster.reason}</span>
                  <button className="button button-primary button-tiny" onClick={() => actions.mergeCluster(cluster)} disabled={disabled}>
                    <Merge size={13} strokeWidth={1.75} aria-hidden="true" />
                    Merge cluster
                  </button>
                </div>
                {cluster.groupIds.flatMap((id) => byId.get(id) ?? []).map((group) => renderPill(group, 'cluster'))}
              </section>
            ))}
          </Section>
        )}

        {active.length > 0 && (
          <Section title="Active" count={active.length} open={!closed.has('active')} onToggle={() => toggleSection('active')}>
            {active.map((group) => renderPill(group, 'list'))}
          </Section>
        )}
        {stale.length > 0 && (
          <Section title="Stale, 3+ days" count={stale.length} open={!closed.has('stale')} onToggle={() => toggleSection('stale')}>
            {stale.map((group) => renderPill(group, 'list'))}
          </Section>
        )}

        {rail && rail.groups.length === 0 && (
          <div className="empty">
            <strong>No open tab groups</strong>
            <p>Declutter this window to sort tabs into named groups. They show up here.</p>
          </div>
        )}
        {rail && rail.groups.length > 0 && visible.length === 0 && (
          <div className="empty"><strong>No matches</strong><p>No group or tab matches "{query}".</p></div>
        )}
      </div>

      {toast && (
        <div key={toast.id} role="status" className={`toast${toast.tone === 'error' ? ' toast-error' : ''}`}>
          <span>{toast.text}</span>
          {toast.canUndo && <button onClick={() => void undo()} disabled={disabled}>Undo</button>}
        </div>
      )}
    </main>
  )
}

interface GroupActions {
  focusTab(tab: OpenTab): void
  closeTab(tab: OpenTab): void
  closeGroup(group: RailGroup): void
  ungroup(group: RailGroup): void
  rename(group: RailGroup, title: string): void
  recolor(group: RailGroup, color: GroupColor): void
  mergeInto(source: RailGroup, target: RailGroup): void
  mergeCluster(cluster: DuplicateCluster): void
}

function Section({ title, count, open, onToggle, tone, children }: {
  readonly title: string; readonly count: number; readonly open: boolean; readonly onToggle: () => void; readonly tone?: 'warn'; readonly children: ReactNode
}) {
  return (
    <div className="section">
      <button className={`section-head${tone === 'warn' ? ' section-warn' : ''}`} aria-expanded={open} onClick={onToggle}>
        <ChevronRight size={13} strokeWidth={2} aria-hidden="true" />
        <span>{title}</span>
        <span className="grow" />
        <span className="num">{count}</span>
      </button>
      {open && children}
    </div>
  )
}

function GroupPill({ group, open, duplicate, disabled, onToggle, onUngroup, onClose }: {
  readonly group: RailGroup; readonly open: boolean; readonly duplicate: boolean; readonly disabled: boolean
  readonly onToggle: () => void; readonly onUngroup: () => void; readonly onClose: () => void
}) {
  const where = windowLabel(group)
  return (
    <div className={`pill g-${group.color}`} data-open={open}>
      <button className="pill-main" onClick={onToggle} aria-expanded={open} aria-label={`${groupName(group)}, ${plural(group.tabs.length, 'tab')}${where ? `, ${where}` : ''}`}>
        <span className="dot" aria-hidden="true" />
        <span className="ell pill-title">{groupName(group)}</span>
        {where && <span className="badge badge-window" aria-hidden="true" title="In another window. Opening a tab switches windows.">{where}</span>}
        {duplicate && <span className="badge">Duplicate</span>}
        <span className="pill-count num" aria-hidden="true">{group.tabs.length}</span>
      </button>
      <span className="pill-actions">
        <button className="icon-button round" onClick={onUngroup} disabled={disabled} aria-label={`Ungroup ${groupName(group)}`} title="Ungroup">
          <Ungroup size={13} strokeWidth={1.75} />
        </button>
        <button className="icon-button round danger" onClick={onClose} disabled={disabled} aria-label={`Close ${groupName(group)}`} title="Close group">
          <X size={13} strokeWidth={2} />
        </button>
      </span>
    </div>
  )
}

function PeekCard({ group, groups, cluster, now, disabled, actions, onDismiss }: {
  readonly group: RailGroup; readonly groups: readonly RailGroup[]; readonly cluster?: DuplicateCluster; readonly now: number
  readonly disabled: boolean; readonly actions: GroupActions; readonly onDismiss: () => void
}) {
  const [mode, setMode] = useState<'tabs' | 'rename' | 'color' | 'merge'>('tabs')
  const [draft, setDraft] = useState(group.title)
  const age = ageText(group.lastUsed, now)
  const where = windowLabel(group)
  const others = groups.filter((item) => item.id !== group.id)
  const toggle = (next: typeof mode) => setMode((current) => (current === next ? 'tabs' : next))
  const submitRename = () => {
    if (!draft.trim()) return
    actions.rename(group, draft)
    setMode('tabs')
  }

  return (
    <div className={`peek g-${group.color}`} role="region" aria-label={`${groupName(group)} tabs`}>
      <div className="peek-head">
        {mode === 'rename' ? (
          <form className="rename" onSubmit={(event) => { event.preventDefault(); submitRename() }}>
            <input className="input input-small" value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="Group name" autoFocus
              onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setMode('tabs'); setDraft(group.title) } }} />
            <button className="button button-primary button-tiny" type="submit" disabled={disabled || !draft.trim()}>Save</button>
          </form>
        ) : (
          <div className="peek-title">
            <b className="ell">{groupName(group)}</b>
            <small className="num">{plural(group.tabs.length, 'tab')}{age ? `, ${age}` : ''}</small>
          </div>
        )}
        <button className="icon-button" onClick={() => toggle('rename')} aria-label="Rename group" title="Rename" aria-pressed={mode === 'rename'}><Pencil size={13} strokeWidth={1.75} /></button>
        <button className="icon-button" onClick={() => toggle('color')} aria-label="Change color" title="Color" aria-pressed={mode === 'color'}><Palette size={14} strokeWidth={1.75} /></button>
        <button className="icon-button" onClick={onDismiss} aria-label="Close preview" title="Close (Esc)"><X size={15} strokeWidth={1.75} /></button>
      </div>

      {where && mode === 'tabs' && (
        <p className="peek-window"><AppWindow size={12} strokeWidth={1.75} aria-hidden="true" />{where}. Opening a tab switches to that window.</p>
      )}

      {mode === 'color' && (
        <div className="swatches" role="group" aria-label="Group color">
          {groupColors.map((color) => (
            <button key={color} className={`swatch g-${color}`} aria-label={color} aria-pressed={color === group.color} disabled={disabled}
              onClick={() => { actions.recolor(group, color); setMode('tabs') }} />
          ))}
        </div>
      )}

      {mode === 'merge' ? (
        <div className="peek-list">
          <p className="peek-hint">Move these tabs into…</p>
          {others.map((target) => (
            <button key={target.id} className={`peek-row g-${target.color}`} onClick={() => actions.mergeInto(group, target)} disabled={disabled}>
              <span className="dot" aria-hidden="true" />
              <span className="ell grow">{groupName(target)}</span>
              {windowLabel(target) && <span className="badge badge-window">{windowLabel(target)}</span>}
              <span className="count num">{target.tabs.length}</span>
            </button>
          ))}
        </div>
      ) : (
        <ul className="peek-list">
          {group.tabs.map((tab) => (
            <li key={tab.id} className="tab-row" data-active={tab.active}>
              <button className="tab-main" onClick={() => actions.focusTab(tab)} title={tab.url}>
                <Favicon tab={tab} />
                <span className="tab-text">
                  <span className="ell">{tab.title}</span>
                  <small className="ell">{hostOf(tab.url) ?? tab.url}</small>
                </span>
              </button>
              <button className="icon-button danger tab-close" onClick={() => actions.closeTab(tab)} disabled={disabled} aria-label={`Close ${tab.title}`} title="Close tab">
                <X size={12} strokeWidth={2} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="peek-foot">
        {cluster && cluster.groupIds.length > 1 && (
          <button className="button button-primary button-tiny" onClick={() => actions.mergeCluster(cluster)} disabled={disabled}>
            <Merge size={13} strokeWidth={1.75} aria-hidden="true" />Merge {cluster.groupIds.length} alike
          </button>
        )}
        {others.length > 0 && (
          <button className="button button-secondary button-tiny" onClick={() => toggle('merge')} aria-pressed={mode === 'merge'} disabled={disabled}>Merge into…</button>
        )}
        <button className="button button-secondary button-tiny" onClick={() => actions.ungroup(group)} disabled={disabled}>Ungroup</button>
        <button className="button button-danger button-tiny" onClick={() => actions.closeGroup(group)} disabled={disabled}>Close group</button>
      </div>
    </div>
  )
}

function letterColor(host: string): string {
  let hue = 0
  for (const char of host) hue = (hue * 31 + char.charCodeAt(0)) % 360
  return `hsl(${hue} 55% 42%)`
}

/** Chrome's favicon when it is a web or data image; otherwise a letter tile, so the row never shows a broken image. */
function Favicon({ tab }: { readonly tab: OpenTab }) {
  const [failed, setFailed] = useState(false)
  const src = tab.favIconUrl && /^(https?:|data:image\/)/.test(tab.favIconUrl) ? tab.favIconUrl : undefined
  if (src && !failed) return <img className="fav" src={src} alt="" width={16} height={16} onError={() => setFailed(true)} />
  const host = hostOf(tab.url) ?? ''
  const letter = (host.replace(/^(developer|docs|mail|calendar|open|news|service)\./, '').match(/[a-z]/i)?.[0] ?? '•').toUpperCase()
  return <span className="fav fav-letter" style={{ background: letterColor(host) }} aria-hidden="true">{letter}</span>
}
