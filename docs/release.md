# How to release Tab Declutter

Use this guide to ship a new version to GitHub and the Chrome Web Store. It records the flow used for v0.3.0. The exact listing copy, permission justifications, and data disclosures are in the [Chrome Web Store guide](chrome-web-store.md).

You need push access to the repository, an authenticated `gh`, `zip` and `unzip`, and [Ardia](https://github.com/ardia-browser/plugins/blob/main/plugins/cli/docs/cli.md) signed in to the publisher account.

## Approval gates

Local edits, commits, builds, and tests need no approval. Get explicit human approval before each of these actions:

| Action | Show the human first |
| --- | --- |
| Push `main` | The commits in `git log --oneline origin/main..main` |
| Create and push the tag | The version and the commit it points to |
| Publish the GitHub release | The release notes and the ZIP name |
| Submit to the Chrome Web Store | The package version and every changed dashboard field |

One approval can cover several actions if it names them. Approval for one release never carries over to the next.

## 1. Sync with origin/main

Do this before you add a dependency or touch `bun.lock`. Dependabot merges to `main` often, so a local branch falls behind quickly.

```sh
git status --short
git fetch origin --tags
git rev-list --left-right --count origin/main...HEAD
```

The working tree must be clean. The first count is how many commits you are behind, and the second is how many you are ahead. If you are behind, rebase:

```sh
git rebase origin/main
```

If `bun.lock` conflicts, keep the `origin/main` version, then run `bun install` to add your dependency changes again. Do not merge the lockfile by hand.

## 2. Bump the version

Every upload needs a higher version than the last one. Find the places that name the current version:

```sh
git grep -nF "$(jq -r .version package.json)" -- package.json manifest.config.ts README.md docs
```

Update each file:

- [ ] `package.json`: `version`.
- [ ] `manifest.config.ts`: `version`. It must match `package.json`.
- [ ] `README.md`: the ZIP name under **Install**.
- [ ] `docs/chrome-web-store.md`: the status line, plus any changed justification or disclosure.
- [ ] `docs/privacy.md`: the date and version, plus any change to what is stored or sent.
- [ ] Store Listing copy in `docs/chrome-web-store.md`: if a user-facing feature or privacy behavior changed, check the summary, detailed description, and screenshots.

If the extension sends new data to the provider, also update the Options privacy note. If the UI changed, regenerate the store images with `store-assets/generate.sh`.

Commit the bump:

```sh
git commit -am "chore(release): bump version to X.Y.Z"
```

## 3. Run the verification gate

```sh
bun install --frozen-lockfile
bun run check
bun run smoke
```

All three must pass. If Chromium is not installed yet, install it once:

```sh
bunx playwright-core install --no-shell chromium
```

The smoke test uses full Chromium, so `--no-shell` skips the separate headless shell download.

## 4. Build and verify the ZIP

Put the release commit on `main` first, so that the ZIP and the tag come from the same commit. In the checkout that has `main`:

```sh
git switch main
git merge --ff-only <release-branch>
bun install --frozen-lockfile
bun run package
git status --short
```

If the fast-forward fails, `main` has diverged. Go back to step 1.

`bun run package` builds `dist/` and writes `tab-declutter-vX.Y.Z.zip` to the repository root. It fails if:

- the versions in `package.json` and `dist/manifest.json` differ;
- `manifest.json` is not at the ZIP root.

Check the printed version and permissions. Git ignores `*.zip`, so the final `git status` must print nothing.

## 5. Tag and publish the GitHub release

These commands are public. Get approval first.

Set the version, then push `main`:

```sh
VERSION=$(jq -r .version package.json)
git push origin main
```

Wait for CI to pass on that commit:

```sh
gh run list --workflow ci.yml --commit "$(git rev-parse HEAD)"
```

Write the release notes to a file outside the repository, then tag and publish:

```sh
git tag -a "v$VERSION" -m "Tab Declutter v$VERSION"
git push origin "v$VERSION"
gh release create "v$VERSION" "tab-declutter-v$VERSION.zip" \
  --verify-tag \
  --title "Tab Declutter v$VERSION" \
  --notes-file /path/to/release-notes.md
```

Check that the release lists the ZIP:

```sh
gh release view "v$VERSION"
```

If you find a problem after this point, release a new patch version. Do not move a published tag.

## 6. Submit to the Chrome Web Store

Run these commands with the dashboard open in Ardia. Refs such as `@e12` are examples. Take each ref from the latest output.

### Handle refs

- Run `ardia browse snapshot -i` after every page change, and use the refs it prints.
- **`ref_drifted`** means the ref now points at an element with another role or name. Ardia did nothing. Run `ardia browse snapshot -i`, find the control again by its label, and retry once with the new ref.
- **`stale_ref`** means the element is gone. Use the same fix.
- Never guess a ref, and never retry the old one.
- When a dialog is open, a snapshot shows only the dialog.

### Open the item

1. Find the tab whose URL contains `/webstore/devconsole`:

   ```sh
   ardia tabs --flat | grep devconsole
   ```

   If there is none, open the [Developer Dashboard](https://chrome.google.com/webstore/devconsole) in Ardia.

2. Attach to it. If it is the active tab, run:

   ```sh
   ardia browse here
   ```

   Otherwise, pass its ID from step 1:

   ```sh
   ardia browse tab <tab-id>
   ardia browse snapshot -i
   ```

3. If you see the item list, select **Tab Declutter**:

   ```sh
   ardia browse click @e12
   ```

4. Confirm that the page shows the ID `dfjepkjclohcjjagnbpecmdbejapchha`:

   ```sh
   ardia browse read
   ```

### Upload the package

1. Select **Package** in the side menu, then **Upload new package**:

   ```sh
   ardia browse snapshot -i
   ardia browse click @e12
   ardia browse snapshot -i
   ardia browse click @e34
   ```

2. Upload the ZIP by its absolute path:

   ```sh
   ardia browse upload 'input[type="file"]' "$PWD/tab-declutter-v$VERSION.zip"
   ```

3. Confirm that the draft shows the new version and no errors:

   ```sh
   ardia browse read
   ```

### Update Privacy

A new permission adds a required justification field, so upload the package first.

1. Select **Privacy** in the side menu, then list the fields:

   ```sh
   ardia browse snapshot -i
   ardia browse click @e12
   ardia browse form
   ```

2. Compare each field with [Complete Privacy practices](chrome-web-store.md#5-complete-privacy-practices). Fill every new or changed one:

   ```sh
   ardia browse fill @e8 "<justification from the guide>"
   ```

3. Compare the data type checkboxes with the [data disclosure](chrome-web-store.md#data-disclosure). Do not assume that an earlier release set them. Select any that are missing:

   ```sh
   ardia browse check @e15
   ```

4. Run `ardia browse form` again to confirm the values. Do not use `ardia browse read` for this, because it can show the old text of an edited field.

5. Select **Save draft**:

   ```sh
   ardia browse snapshot -i
   ardia browse click @e20
   ```

### Update the Store Listing, if needed

If the listing copy or images changed, select **Store listing** and update them from [Prepare the listing](chrome-web-store.md#3-prepare-the-listing). Use the same `form`, `fill`, and **Save draft** steps.

### Submit for review

Get approval before this step.

1. Select **Submit for review**. If the button is disabled, select **Why can't I submit?** to see what is missing.

   ```sh
   ardia browse snapshot -i
   ardia browse click @e21
   ```

2. Read the confirmation dialog. Check whether the version publishes automatically after review, then confirm:

   ```sh
   ardia browse snapshot -i
   ardia browse click @e3
   ```

3. Confirm that the page shows `Status: Pending review`:

   ```sh
   ardia browse read | grep -F 'Status: Pending review'
   ```

The release is submitted only when that status appears. Reviews usually take a few days, but can take weeks.

## Future: full CI automation

A tag-triggered workflow could run steps 3 and 4, create the GitHub release, and upload the ZIP through the Chrome Web Store API. See [Automate later updates](chrome-web-store.md#8-automate-later-updates) for the API link and credentials. Keep human approval on the publish job, for example with a protected GitHub environment. Changes to Privacy or Store Listing fields would still need the dashboard.
