# Privacy policy

Last updated: 26 December 2026. This policy covers version 0.3.0, which adds the side panel and sends the names of open tab groups to your provider. Earlier versions do neither.

Tab Declutter runs entirely in your browser. It has no backend, user account, telemetry, advertising, or remote code. Tab Declutter's developer receives none of your data.

## What is stored in your browser

`chrome.storage.local` stores your chosen provider, API key, model ID, optional base URL, last-used lens, and custom lenses. Only trusted extension pages can read it.

`chrome.storage.session` stores what Undo needs for the windows your last change touched: each tab's ID, title, full URL, position, pinned and split-view state, group, last-used time, and opener tab, plus group names, colors, and collapsed state. The URL is stored as Chrome reports it, including any query string. This data is never sent anywhere. Chrome clears it when the browser session ends.

## What is sent to your AI provider

Data is sent only when you select **Group tabs** in the popup, select **Declutter** in the side panel, or press the keyboard shortcut. It goes directly to the provider you configured. That provider's own privacy policy then applies.

Each request contains:

- the name and instruction of the lens you picked;
- for each eligible tab in the active window: a temporary reference such as `T1`, the tab title, and the URL with credentials, query string, fragment, and local file paths removed;
- the names of tab groups already open in that window, so the model can add tabs to an existing group instead of making a second group with the same name.

When you use the **Session** lens, each tab may also include:

- a rounded time since you last used it, such as "just now", "25 min ago", or "yesterday". Exact timestamps are never sent;
- the temporary reference of the tab that opened it, if that tab is still open. Chrome tab IDs are never sent.

Other lenses never send time or opener information.

Your API key is sent only to your configured provider, to authenticate the request.

## What is never collected

Tab Declutter does not read or collect page contents, browsing history, bookmarks, cookies, form data, or your identity. Pinned and split-view tabs are never sent. It does not log API keys, tab data, or provider responses.

## Side panel

The **Manage groups** side panel reads the tab groups, tab titles, URLs, favicons, and last-used times in every open window and shows them only on your screen. Merging, renaming, recoloring, ungrouping, and closing happen in Chrome, in any open window, and send nothing to your provider. Only **Declutter** sends a grouping request, as described above.

## Network access

Chrome asks you to allow access to your provider's address when you select **Save settings**. Tab Declutter requests access to that one address only. When you switch providers, it removes access to the previous one.

## Contact

Report problems at <https://github.com/iurysza/tab-declutter/issues>.
