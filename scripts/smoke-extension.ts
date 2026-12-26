import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

/**
 * Runs the built extension in Chrome for Testing with an empty, disposable profile.
 * Branded Chrome ignores --load-extension, so it cannot be used here.
 */
const dist = resolve('dist')
const profile = mkdtempSync(join(tmpdir(), 'tab-declutter-smoke-'))
const server = createServer((request, response) => {
  response.setHeader('content-type', 'text/html')
  response.end(`<title>${request.url?.slice(1)}</title>`)
})
await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
const executablePath = process.env.SMOKE_CHROMIUM
const context = await chromium.launchPersistentContext(profile, {
  ...(executablePath ? { executablePath } : { channel: 'chromium' }),
  headless: true,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
})

try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15_000 })
  const layout = () => worker.evaluate(async () => {
    const groups = new Map((await chrome.tabGroups.query({})).map((group) => [group.id, `${group.title}/${group.color}`]))
    const windows = new Map<number, string[]>()
    for (const tab of await chrome.tabs.query({})) {
      if (!tab.url?.startsWith('http')) continue
      windows.set(tab.windowId, [...(windows.get(tab.windowId) ?? []), `${tab.title}[${groups.get(tab.groupId) ?? '-'}]`])
    }
    return [...windows.values()].map((tabs) => tabs.join(' ')).sort()
  })
  const settles = async (expected: readonly string[], step: string) => {
    const deadline = Date.now() + 5000
    let actual = await layout()
    while (JSON.stringify(actual) !== JSON.stringify(expected) && Date.now() < deadline) {
      await new Promise((done) => { setTimeout(done, 100) })
      actual = await layout()
    }
    assert.deepEqual(actual, expected, step)
    console.log(`ok ${step}`)
  }

  await worker.evaluate(async (origin) => {
    const open = async (windowId: number, name: string) => (await chrome.tabs.create({ windowId, url: origin + name, active: false })).id!
    const group = async (windowId: number, tabIds: [number, ...number[]], title: string, color: 'blue' | 'red') => {
      const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } })
      await chrome.tabGroups.update(groupId, { title, color })
    }
    const first = (await chrome.windows.getAll())[0]!.id!
    const a1 = await open(first, 'a1')
    const a2 = await open(first, 'a2')
    const second = (await chrome.windows.create({ url: `${origin}b1`, focused: false }))!
    const b2 = await open(second.id!, 'b2')
    await group(first, [a1, a2], 'Manage email', 'blue')
    await group(second.id!, [second.tabs![0]!.id!, b2], 'manage emails', 'red')
  }, base)
  const blue = 'a1[Manage email/blue] a2[Manage email/blue]'
  const red = 'b1[manage emails/red] b2[manage emails/red]'
  await settles([blue, red], 'two windows with one group each')

  const panel = await context.newPage()
  await panel.setViewportSize({ width: 360, height: 800 })
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/sidepanel/index.html`)
  const undo = async () => {
    await panel.getByRole('button', { name: /^Undo/ }).last().click()
    await panel.getByText('Undone. Tabs are back').waitFor()
  }
  const openGroup = () => panel.getByRole('button', { name: /^Manage email, 2 tabs/ }).last().click()
  panel.setDefaultTimeout(5000)
  await panel.getByText('2 open groups, 4 tabs · 2 windows').waitFor()

  await openGroup()
  await panel.getByRole('button', { name: 'Change color' }).click()
  await panel.getByRole('button', { name: 'green', exact: true }).click()
  await settles([blue.replaceAll('blue', 'green'), red], 'recolor')
  await undo()
  await settles([blue, red], 'undo recolor')

  await panel.getByRole('button', { name: 'Ungroup all' }).click()
  await settles(['a1[-] a2[-]', 'b1[-] b2[-]'], 'ungroup all windows')
  await undo()
  await settles([blue, red], 'undo ungroup all windows')

  // Leave only the group in the first window, so merging it away closes that window.
  await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({})
    const target = tabs.find((tab) => tab.title === 'b1')!
    await chrome.tabs.move(tabs.find((tab) => tab.url?.startsWith('chrome-extension:'))!.id!, { windowId: target.windowId, index: -1 })
    await chrome.tabs.remove(tabs.filter((tab) => tab.url === 'about:blank').map((tab) => tab.id!))
  })
  await panel.reload()
  await openGroup()
  await panel.getByRole('button', { name: 'Merge into…' }).click()
  await panel.locator('.peek-row', { hasText: 'manage emails' }).click()
  await settles([`${red} a1[manage emails/red] a2[manage emails/red]`], 'merge that closes the source window')
  await undo()
  await settles([blue, red], 'undo reopens the closed window')
} finally {
  await context.close()
  server.close()
  rmSync(profile, { recursive: true, force: true })
}
console.log('extension smoke passed')
