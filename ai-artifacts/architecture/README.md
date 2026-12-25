---
description: How Tab Declutter is built. The layer map, the group, undo and shortcut flows with their failure paths, and the privacy boundary between the browser and the AI provider.
---

# Tab Declutter architecture

Tab Declutter is a Manifest V3 Chrome extension with no backend. A popup, a side panel, and a keyboard shortcut ask the service worker to group tabs or edit open groups. The service worker asks the user's AI provider how to group them, checks the answer, and changes the tab strip. A stored Undo snapshot lets the user attempt to restore the previous layout.

This guide covers what the code doesn't make obvious:

- [Layers and dependency rule](#layers-and-dependency-rule)
- [Grouping flow](#grouping-flow)
- [Undo and crash recovery](#undo-and-crash-recovery)
- [Keyboard shortcut](#keyboard-shortcut)
- [Side panel (Docked Group Rail)](#side-panel-docked-group-rail)
- [Privacy boundary](#privacy-boundary)
- [Lenses and prompts](#lenses-and-prompts)
- [Where to make common changes](#where-to-make-common-changes)

For the Options save sequence, origin permissions, and partial failures, read [Provider access and settings](provider-access.md). The [privacy policy](../../docs/privacy.md) lists stored and sent data. [ADR-0001](../../docs/decisions/ADR-0001-use-ai-sdk-in-service-worker.md) explains why the AI SDK runs inside the service worker.

## Layers and dependency rule

The code follows a functional core and imperative shell. Pure logic sits in the middle. Chrome and network effects sit at the edges.

```mermaid
flowchart LR
  subgraph UI["UI (extension pages)"]
    popup["popup/Popup.tsx"]
    panel["sidepanel/SidePanel.tsx"]
    options["options/Options.tsx"]
    runtime["ui/runtime.ts"]
  end
  subgraph SW["Service worker"]
    bg["background/index.ts"]
    dispatch["background/dispatch.ts"]
  end
  subgraph App["application/ (use cases)"]
    group["groupCurrentWindow"]
    undo["undoLastGrouping"]
    saved["groupWithSavedLens"]
    state["getPopupState"]
    manage["manage-groups (rail)"]
    ports["ports.ts"]
  end
  subgraph Domain["domain/ (pure)"]
    d["criteria · tabs · prompt · classification · settings · undo · groups · reconcile"]
  end
  subgraph Adapters["adapters/"]
    chrome["chrome/*"]
    ai["ai/*"]
  end
  popup --> runtime -->|"chrome.runtime.sendMessage"| bg
  panel --> runtime
  options --> chrome
  bg --> dispatch --> App
  bg -->|"chrome.commands"| saved
  App --> Domain
  App --> ports
  Adapters -.->|implement| ports
  bg -->|wires| Adapters
```

| Layer | Folder | Rule |
| --- | --- | --- |
| Domain | `src/domain/` | Pure functions and types. No `chrome`, no network, no clock. Tests run without a browser. |
| Application | `src/application/` | Use cases. Talk to the world only through the interfaces in `ports.ts`. Tested with in-memory fakes in `application.test.ts`. |
| Adapters | `src/adapters/` | The only code that calls `chrome.*` or the AI SDK. Each implements one port. |
| Service worker | `src/background/` | Wires adapters into `AppPorts`, then routes popup messages and shortcut commands to use cases. |
| UI | `src/popup/`, `src/sidepanel/`, `src/options/`, `src/ui/` | React. The popup and side panel never change tabs directly. They send messages through `ui/runtime.ts`. The side panel only subscribes to `chrome.tabs`, `chrome.tabGroups`, and `chrome.windows` events to know when to re-read. |

`AppPorts` has seven ports: `workspace` (read, group, and restore tabs in one window), `groups` (read open groups in every window and make direct edits for the side panel), `settings`, `undo`, `permission`, `classifier` (the AI call), and `clock`. The clock is a port so that the "last used" rounding in the Session lens stays testable.

The Options page is an exception. It reads and writes settings, and requests host permissions, directly through `adapters/chrome/chrome-storage.ts` and `chrome-permissions.ts`. Chrome only lets a page request permissions from a user gesture in that page, so this can't go through the service worker. [inferred]

### Messages between popup and service worker

`application/runtime-messages.ts` defines every request, checked with Zod in `createDispatch`:

| Request | Use case |
| --- | --- |
| `get-popup-state` | `getPopupState`: configuration, lenses, selected lens, eligible tab count, and whether Undo is available |
| `select-criterion` | `settings.saveSelectedCriterion`: remembers the lens for next time and for the shortcut |
| `group-tabs` | `groupCurrentWindow` |
| `undo` | `undoLastGrouping` |
| `get-rail-state` | `getRailState`: open groups in every window with window numbers, duplicate clusters, staleness, window count, lens, configured, canUndo |
| `focus-tab`, `close-tabs`, `close-group` | direct tab actions from the side panel |
| `ungroup-groups` | `ungroupGroups`: given groups, or every group in every window. Undoable |
| `update-group` | `updateGroup`: rename or recolor. Undoable |
| `merge-groups` | `mergeGroups`: moves every source tab into the target group, across windows if needed. Undoable |

`group-tabs` takes an optional `windowId` because the side panel's window is not always the focused one. `get-rail-state` takes the panel's `windowId` so the rail knows which groups are local. The edit messages carry only group IDs: the use case looks each group up in the all-windows read and acts on that group's own window.

Every response is `{ ok: true, data? }` or `{ ok: false, error: { code, message } }`. Messages are always user-facing sentences, never raw provider errors.

## Grouping flow

`groupCurrentWindow` in `src/application/group-current-window.ts` is the core of the product. The popup and the shortcut both end up here.

```mermaid
sequenceDiagram
  participant Caller as Popup or shortcut
  participant UC as groupCurrentWindow
  participant Tabs as chromeWorkspace
  participant Model as aiSdkClassifier
  participant Undo as chromeUndo (session storage)

  Caller->>UC: criterionId
  UC->>UC: parseProviderSettings, permission.contains, getCriterion
  UC->>Tabs: capture()
  Tabs-->>UC: WindowSnapshot
  UC->>UC: createCandidates + buildClassificationPrompt
  UC->>Model: classify(settings, prompt)
  Model-->>UC: { groups: [{ name, tabs: ["T1", ...] }] }
  UC->>UC: normalizeClassification → GroupingPlan
  alt no usable groups
    UC-->>Caller: ok { groupCount: 0 }
  else plan has groups
    UC->>Undo: save { phase: "pending", snapshots, previous? }
    UC->>Tabs: apply(plan, snapshot)
    alt apply fails
      UC->>Tabs: restore(snapshot)
      UC->>Undo: put back previous, or clear
      UC-->>Caller: error "Tabs could not be grouped. Use Undo to restore them"
    else apply succeeds
      UC->>Undo: save { phase: "ready", snapshots }
      UC-->>Caller: ok { groupCount, tabCount }
    end
  end
```

Nothing touches a tab until the model's answer passes two checks:

1. **Schema.** The AI SDK asks for structured output against `classificationSchema`. A malformed answer becomes the `invalid-response` error.
2. **`normalizeClassification`.** It trims names, drops blank names, ignores references the model invented, assigns each tab at most once, drops groups with fewer than two tabs, and assigns colors in a fixed order.

Early exits return an error before any change. The error codes are defined in `domain/result.ts`.

| Condition | Code | Message shown |
| --- | --- | --- |
| No valid provider settings | `not-configured` | "Add a provider first" |
| Host permission missing | `permission-missing` | "Allow access to the provider in Settings" |
| Unknown lens ID | `invalid-request` | "Choose a grouping criterion" |
| Fewer than two eligible tabs | `not-enough-tabs` | "Open at least two unpinned tabs" |
| Provider rejects the key (401/403) | `provider-auth` | "Check the provider API key" |
| Provider rate limit (429) | `provider-rate-limit` | "The provider is busy. Try again shortly" |
| Network or other HTTP failure | `provider-unreachable` | "Could not reach the provider", or "The provider could not complete the request" |
| Output fails the schema | `invalid-response` | "The model did not return usable groups" |

A model answer with no usable groups isn't an error. It returns `groupCount: 0`, and the popup shows "No clear groups found. Nothing changed."

The prompt also lists the names of groups already open in the window (`existingGroupNames`, deduplicated by `normalizeGroupTitle`, at most 25) as untrusted JSON, so the model can reuse a name instead of inventing a near-duplicate.

`chromeWorkspace.apply` runs `planWorkspaceChanges` from `domain/reconcile.ts`. A planned group whose normalized name matches an open group reuses it: its new tabs join that group, and it keeps its color. Each open group is reused at most once. Other planned groups are created. Tabs the plan leaves out are ungrouped last. Reused groups are filled before anything is ungrouped, so Chrome never deletes a group that is about to be reused. Before each call it re-checks which tabs still exist (`surviving`), because the user can close tabs while the model is thinking.

## Undo and crash recovery

`UndoRecord` in `application/ports.ts` holds one `WindowSnapshot` per window the change touched. Grouping and single-window rail edits store one. A cross-window merge, or Ungroup all across several windows, stores one per window, and Undo restores each in turn. The record has two phases:

```mermaid
stateDiagram-v2
  [*] --> None
  None --> Pending: grouping starts changing tabs
  Ready --> Pending: grouping again (keeps old Ready as previous)
  Pending --> Ready: apply succeeded
  Pending --> None: apply failed, restore succeeded, no previous
  Pending --> Ready: apply failed, restore succeeded, previous restored
  Ready --> None: Undo succeeded
  Pending --> Ready: Undo of a pending record with previous
  Pending --> None: Undo of a pending record without previous
```

- The record lives in `chrome.storage.session`, not in memory. Chrome can suspend the service worker at any time, and session storage survives that. It is cleared when the browser session ends.
- **Pending is written just before the first change.** If the worker dies halfway through `apply`, the pending snapshot is still there, so the popup still offers Undo. `getPopupState` reports `canUndo` whenever any record exists.
- **Keeping `previous`.** A new grouping stores the last ready snapshot as `previous`. If the new grouping fails and rolls back, the user can still undo the earlier grouping.
- **Only one level.** A successful grouping replaces the ready snapshot.
- **If restore fails during a rollback**, the pending record stays. The user gets an error, and Undo can try again.

`chromeWorkspace.restore` uses `buildRestorePlan` from `domain/undo.ts`. It ungroups the affected tabs wherever they are now, moves each surviving tab back to its saved window and index, and rebuilds each old group with its title, color, and collapsed state. If a cross-window merge emptied and closed the saved window, restore opens a new unfocused window seeded with the first surviving tab. Closed tabs are skipped. The result is best-effort if tabs moved or opened in the meantime.

[inferred] No lock serializes `groupCurrentWindow` and `undoLastGrouping` across popup messages and shortcut commands. Both read and write the same `chrome.storage.session` Undo record. The recovery sequence above describes one operation at a time; overlapping operations can replace each other's snapshots. The tests cover sequential calls, not overlapping ones.

## Keyboard shortcut

The shortcut groups tabs with the last lens the user picked, without opening the popup.

- `manifest.config.ts` declares the command `group-tabs` (from `application/commands.ts`) with the suggested key `Alt+Shift+G`. Chrome can refuse a suggested key that clashes with another extension. The popup then shows "No keyboard shortcut set." and a link to `chrome://extensions/shortcuts`.
- `background/index.ts` listens on `chrome.commands.onCommand` and calls `groupWithSavedLens`. That use case reads `settings.loadSelectedCriterion()` and calls `groupCurrentWindow`, so the shortcut has the same checks and Undo as the popup.
- The popup saves the lens with `select-criterion` whenever the user picks one. `getPopupState` falls back to `defaultCriterionId` (`project`) and saves it if the stored lens no longer exists, for example after a custom lens is deleted.

With no popup open, the toolbar badge is the only feedback. `adapters/chrome/chrome-badge.ts` handles it:

| State | Badge | Tooltip |
| --- | --- | --- |
| Working | `…` on indigo | "Tab Declutter: grouping tabs…" |
| Done | group count on green, or `0` | "Tab Declutter: made N groups" or "no clear groups found" |
| Failed | `!` on red | "Tab Declutter: " plus the error message |

The badge clears after 4 seconds using `setTimeout`. If the user presses the shortcut again within that window, the earlier timer can clear the newer badge early. [inferred]

## Side panel (Docked Group Rail)

`manifest.config.ts` declares the `sidePanel` permission and `side_panel.default_path`. The popup's **Manage groups** button calls `chrome.sidePanel.open({ windowId })`. Chrome only allows that inside a user gesture, so the popup reads its window ID when it mounts, not in the click handler.

The panel reads its own window with `chrome.windows.getCurrent()` and asks for `get-rail-state`. The rail lists open groups in **every** normal window (`chrome.tabs.query({ windowType: 'normal' })` plus `chrome.tabGroups.query({})`). **Declutter** stays scoped to the panel's window. `domain/groups.ts` derives everything shown:

- **Window order.** `buildRailView(groups, now, currentWindowId)` numbers the panel's window 1 and other windows 2, 3, … by ascending Chrome window ID (creation order). Active and Stale both list the panel's window first, then other windows. Inside a window, Active keeps strip order and Stale lists the oldest first. `windowCount` counts windows that hold a group; the header appends "· K windows" when it is above 1. Groups outside the panel's window carry a "Window N" badge on the pill, the merge list, and the peek card, because opening one of their tabs switches windows (`focusTab` focuses both the tab and its window).

- **Duplicate clusters.** Clusters span windows. `detectDuplicateGroupClusters` links two groups when their normalized titles match (case, accents, punctuation, simple plurals, and Session prefixes such as "Yesterday:" ignored) or when they share a dominant host. A dominant host covers at least half of a group's tabs and at least two of them, or the only tab in a one-tab group. `twitter.com` folds into `x.com`. Multi-project hosts such as `github.com`, `docs.google.com`, `notion.so`, `figma.com`, and `localhost` never count, because two GitHub-heavy groups are usually different work. Links are transitive (union-find). Each cluster gets a short reason ("Same title" or "Shared domain: x.com") and a merge target: most tabs, then most recently used, then first in rail order, so ties stay in the panel's window.
- **Staleness.** A group is stale when its most recent `lastAccessed` is 3+ days old. Groups with no known time are never stale.
- **Merge plan.** `planMerge` lists source tabs in rail order and never includes the target's own tabs. `chrome.tabs.group({ groupId })` can't pull tabs across windows, so `chromeTabGroups.moveTabsToGroup` reads the target's window with `chrome.tabGroups.get`, moves stray tabs there with `chrome.tabs.move(id, { windowId, index: -1 })`, then groups them. Chrome removes the emptied source groups, and closes a source window left with no tabs.

Ungroup, rename, recolor, and merge go through `runUndoableChange` (`application/undoable-change.ts`), the same pending/ready protocol as grouping, so the toast's **Undo** and the header Undo button restore every window the change touched. Closing tabs or groups is not undoable: Undo skips closed tabs. Chrome's own "Reopen closed tab" still works.

The panel stays live by listening to `chrome.tabs`, `chrome.tabGroups`, and `chrome.windows.onCreated`/`onRemoved` events in `sidepanel/client.ts` and re-reading after a 150 ms quiet period, so a merge that fires dozens of events refreshes once.

Everything the panel shows stays on the screen. The only provider call it makes is **Declutter**, which is the normal grouping flow with the saved lens.

## Privacy boundary

The only data that leaves the browser is the prompt sent to the user's provider. The domain layer builds the prompt, so the whole boundary is testable without Chrome.

```mermaid
flowchart LR
  subgraph Browser
    rec["TabRecord<br/>id, title, url, index,<br/>lastAccessed, openerTabId"]
    cand["TabCandidate<br/>reference T1, title,<br/>minimized url,<br/>lastUsed bucket, openedFrom T-ref"]
    prompt["Prompt JSON<br/>fields allowed by the lens"]
  end
  provider["User's AI provider"]
  rec -->|"createCandidates: isEligibleTab, minimizeUrl, describeAge"| cand
  cand -->|"visibleFields(criterion)"| prompt
  prompt -->|"HTTPS, user's key"| provider
```

Four steps narrow the data:

1. **`isEligibleTab`** drops pinned tabs and split-view tabs. They're never sent and never moved.
2. **`minimizeUrl`** keeps only origin and path. Credentials, query strings, and fragments are removed. `file:` URLs become `file://local`. Other schemes keep only the scheme.
3. **`createCandidates`** replaces Chrome tab IDs with references `T1`, `T2` and so on in window order. It rounds `lastAccessed` into coarse buckets with `describeAge` ("just now", "25 min ago", "yesterday"). It maps `openerTabId` to a `T` reference only if the opener is also eligible.
4. **`visibleFields`** in `domain/prompt.ts` is the gate. Only a criterion with `signals: 'session'` sends `lastUsed` and `openedFrom`. Every other lens, including all custom lenses, sends only `reference`, `title`, and `url`. `domain.test.ts` covers this.

One field is not per tab: the names of groups already open in the window go into the prompt for every lens, so new tabs can join them. Group names are user-chosen or earlier model output and are marked untrusted like titles. `groups.test.ts` covers this.

Other protections:

- **Prompt injection.** The system prompt marks titles and URLs as untrusted data and tells the model to ignore instructions in them. `normalizeClassification` then ignores any reference the model invents. A hostile page title can at worst produce a bad group name, and never a change to a tab outside the window.
- **API key storage.** The key is kept in `chrome.storage.local`. `restrictLocalStorage` sets the access level to `TRUSTED_CONTEXTS`, so content scripts couldn't read it even if one were added.
- **Host permissions.** The manifest declares broad optional hosts. At runtime, Options requests only the configured provider's origin. After it saves settings for a different origin, it tries to remove the previous grant. See [Provider access and settings](provider-access.md) for failures that leave a grant behind.
- **Contract checks.** `scripts/verify-project.ts` runs in `bun run check`. It fails the build if source code calls `console.*`, if a string looks like a real API key, if content scripts appear, or if permissions change.

Chrome has no tab-creation time. The Session lens is therefore an approximation built from `lastAccessed` (Chrome 121 and newer), `openerTabId` (only while the opener is still open), and tab order.

## Lenses and prompts

A lens, called `Criterion` in the code, is a name, a short description for the popup, a model instruction, and a `signals` level. The built-in lenses live in `builtInCriteria` in `domain/criteria.ts`:

| ID | Name | Signals | Groups by |
| --- | --- | --- | --- |
| `project` (default) | Project | basic | the goal the tabs serve, across sites |
| `topic` | Topic | basic | subject matter |
| `session` | Session | session | when tabs were used, and which tab opened which |
| `next-step` | Next step | basic | four fixed groups: "Act now", "Read later", "Reference", "Probably done" |

Custom lenses from Options are stored as `CustomCriterion` and always get `signals: 'basic'`.

`buildClassificationPrompt` combines a shared system prompt with the lens. The system prompt holds the safety rules, a target of 3 to 7 groups, no catch-all groups, and naming rules (2 to 4 words, in the language of the tab titles). The lens part is "Grouping lens: {name}", the instruction, and the tab JSON in window order. Each lens instruction also contains its own naming rule, and a domain test enforces that.

Lens IDs were renamed in v0.2.0. The project doesn't keep backward compatibility, so a saved lens from v0.1.x that no longer exists falls back to Project.

## Where to make common changes

| Change | Start in | Also update |
| --- | --- | --- |
| Add or tune a built-in lens | `domain/criteria.ts` | `domain.test.ts` (lens list and naming rule), README lens table |
| Send a new tab signal to the model | `domain/tabs.ts` (`TabRecord`, `TabCandidate`), `adapters/chrome/chrome-workspace.ts` | `visibleFields` gate, `docs/privacy.md`, the Options privacy note, the store data disclosure |
| Add a provider | `domain/settings.ts` (`providerKinds`, default base URL), `adapters/ai/create-model.ts` | Options provider list, README provider table |
| Add a popup action | `application/runtime-messages.ts`, a new use case, `background/dispatch.ts` | `dispatch.test.ts`, `ui/runtime.ts` |
| Tune duplicate detection or staleness | `domain/groups.ts` | `domain/groups.test.ts` |
| Add a side panel action | `application/runtime-messages.ts`, `application/manage-groups.ts`, `TabGroupsPort` in `ports.ts`, `adapters/chrome/chrome-tab-groups.ts` | `dispatch.ts`, `SidePanel.test.tsx` |
| Change shortcut feedback | `adapters/chrome/chrome-badge.ts` | |
| Change store images | `store-assets/screenshot-src.html`, `tile-src.html` | Run `store-assets/generate.sh` |
