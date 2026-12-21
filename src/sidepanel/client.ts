import type { RuntimeRequest, RuntimeResponse } from '../application/runtime-messages'
import { runtimeClient } from '../ui/runtime'

export interface SidePanelApi {
  send(request: RuntimeRequest): Promise<RuntimeResponse>
  /** The window this panel is docked in. */
  getWindowId(): Promise<number>
  /** Calls back after tab, group, or window changes settle in any window. Returns an unsubscribe function. */
  subscribe(onChange: () => void): () => void
  openOptions(): Promise<void>
}

const settleMs = 150

/**
 * The panel only listens for changes here; every change to tabs goes through the
 * service worker, like the popup. Bursts of events (a merge fires dozens) refresh once.
 */
function subscribe(onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => { timer = undefined; onChange() }, settleMs)
  }
  const events = [
    chrome.tabs.onCreated, chrome.tabs.onRemoved, chrome.tabs.onUpdated, chrome.tabs.onMoved,
    chrome.tabs.onAttached, chrome.tabs.onDetached, chrome.tabs.onActivated,
    chrome.tabGroups.onCreated, chrome.tabGroups.onRemoved, chrome.tabGroups.onUpdated, chrome.tabGroups.onMoved,
    chrome.windows.onCreated, chrome.windows.onRemoved,
  ] as const
  for (const event of events) (event as chrome.events.Event<() => void>).addListener(schedule)
  return () => {
    if (timer !== undefined) clearTimeout(timer)
    for (const event of events) (event as chrome.events.Event<() => void>).removeListener(schedule)
  }
}

export const sidePanelClient: SidePanelApi = {
  send: runtimeClient.send,
  getWindowId: async () => (await chrome.windows.getCurrent()).id ?? chrome.windows.WINDOW_ID_CURRENT,
  subscribe,
  openOptions: runtimeClient.openOptions,
}
