import { groupTabsCommand } from '../application/commands'
import type { RuntimeRequest, RuntimeResponse } from '../application/runtime-messages'

export const runtimeClient = {
  async send(request: RuntimeRequest): Promise<RuntimeResponse> {
    try { return await chrome.runtime.sendMessage(request) }
    catch { return { ok: false, error: { code: 'apply-failed', message: 'Tab Declutter could not complete the request' } } }
  },
  openOptions: (): Promise<void> => chrome.runtime.openOptionsPage(),
  /** The shortcut the user has assigned, or undefined when none is set. */
  async getShortcut(): Promise<string | undefined> {
    const commands = await chrome.commands.getAll()
    return commands.find((command) => command.name === groupTabsCommand)?.shortcut || undefined
  },
  /** The window the calling page belongs to. */
  getWindowId: async (): Promise<number> => (await chrome.windows.getCurrent()).id ?? chrome.windows.WINDOW_ID_CURRENT,
  /** Must run inside the click handler: Chrome only opens the side panel from a user gesture. */
  openSidePanel: (windowId: number): Promise<void> => chrome.sidePanel.open({ windowId }),
  openShortcutSettings: async (): Promise<void> => { await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }) },
}
