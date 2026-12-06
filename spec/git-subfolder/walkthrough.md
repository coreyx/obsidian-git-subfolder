# Walkthrough: Git Subfolder

Git Subfolder is an Obsidian desktop plugin that manages vault folders that are their own Git repositories, in independent, submodule or subtree mode. It has a one-click Sync, guided setup and teardown, and read-only awareness of obsidian-git. The first beta, `0.1.0-beta.1`, is published as a GitHub prerelease.

## What Was Implemented

### 1. Git layer (`src/git/`)
- **runner, queue, log, errors**: system `git` is run with argument arrays and a non-interactive environment. Writes are serialized per repository, long operations can be cancelled (the whole process tree is killed), and logged commands are redacted.
- **guard**: the only way to run Git on the vault repository. Typed, path-scoped operations plus a deny list (no `add -A`, `reset`, `clean`, `stash`, and so on). Commits use `--only` so other staged files stay staged. Locks are waited on once, never deleted.
- **parse, locks**: pure parsers and lock detection.

### 2. Core (`src/core/`)
- **detect, classify, paths, registry**: Git facts decide a folder's state. The registry stores only the user's choices.
- **repo, submodule, subtree, sync, store**: everyday operations, Sync (fetch, pull, push; stops before pushing on conflicts), the Incoming list, auto-fetch, safe auto-pull, Sync all, cancel.
- **plan, plans/setup, plans/finish, plans/repair, archive, exclude**: setup and teardown as plans (preflight, plan screen, executor that stops at the first failure). An archive is made before anything is deleted. Exclude-file editing adds and removes exactly one line.
- **ogit, diagnostics, commitMessage**: obsidian-git probe (read-only), copyable diagnostics without absolute paths or credentials, message templates.

### 3. Interface (`src/ui/`, `src/main.ts`, `src/app.ts`)
- View with folder selector, Sync, counts, banners, Incoming, changes with diffs, commit box, submodule and subtree cards. Setup, finish and repair wizards. Settings tab, status-bar item, ribbon (with a context menu), commands and a folder context-menu item.

### 4. Release
- README, MIT license, changelog, CI workflow (Linux and Windows) and a tag-triggered release workflow that checks the tag against both versions and publishes the three assets as a prerelease.

## Deviations from the design
- **Submodule teardown does not run `git submodule deinit`.** It empties the working tree, which would delete the files "keep the files" must keep. The registration is removed with `rm --cached` and config edits instead.
- **A vault commit for a submodule removal sets the folder aside for a moment** so Git records its removal rather than its files, then puts it back.
- **`rm --cached` uses `-f`** (still index-only), needed for a gitlink that was staged but never committed.
- `git subtree push` works on a dirty vault repository; only `pull` and `add` need a clean tree, so the check applies to those.

## Verification & Test Results

### Automated Tests
`npm test` (Vitest, real temporary Git repositories, local bare remotes): **22 files, 287 tests, all passed**. Lint, type check and build: **no errors**. Coverage: 90.6% statements, 80.9% branches overall; the guard, finish planners, archive and exclude code are at or above 93% lines. The UI files are excluded from coverage and covered by the in-app checks below.
- All nine setup combinations (three modes by three sources), plus no-parent, offset-repository, tracked-folder and ignore-rule cases: **Passed**.
- Finish keep, remove, independent and stop for every mode, with warnings, push-first, archive-declined, typed confirmation, optional vault commit: **Passed**. After "keep", an `add -A` sweep records plain files and `fsck` is clean.
- Exposed repository and stray gitlink repair: **Passed**, nested repository untouched.
- Sync, conflicts stopping before push, auto-fetch and notification, safe auto-pull, Sync all with a failing folder, cancel with no remaining connection: **Passed**.
- Performance (thousands of files, event loop keeps running), paths with spaces and non-ASCII characters, global Git config unchanged, no forbidden command on the vault repository: **Passed**.
- One test timing assertion was too strict on a fast Linux runner and failed the first release run; it was fixed and the tag re-created before any release existed.

### In-app verification (throwaway Obsidian instance, scratch vault)
- Plugin loads, ribbon opens the view, empty state shown, 11 commands registered: **Passed**.
- Setup wizard end to end on an existing repository (independent): **Passed**. Sync pulled an agent commit ("Pulled 1 commit"): **Passed**.
- Change list: accessible names, arrow-key navigation, stage, diff, commit: **Passed**. Theme variables resolve in light and dark: **Passed**.
- Exposed warning with one-click fix; finish-and-remove with typed confirmation and archive: **Passed**.
- Disabling the plugin removes the view, ribbon and commands and leaves no `git` process: **Passed**.
- This found a real bug (a dynamic `import()` of a Node module fails inside Obsidian, so every Git call failed). It was fixed by importing statically, and re-verified.
- obsidian-git was simulated by enabling its id and a settings file with "update submodules" on. Independent folders correctly produce no submodule warning.

### Release
Tag `0.1.0-beta.1` (no leading `v`) equals the manifest and package versions. The release is a prerelease with exactly `main.js`, `manifest.json` and `styles.css`. The downloaded `main.js` passes a syntax check and has no dynamic Node imports. The pre-publish scan of commit messages and diffs found no absolute paths, usernames, non-noreply emails or credentials.

## Manual Verification
1. In a test vault with BRAT, add `coreyx/obsidian-git-subfolder` as a beta plugin. The repository is private, so BRAT needs a GitHub token with read access (settings in BRAT).
2. Enable Git Subfolder, click the ribbon icon, and run the setup wizard on a folder that clones your agent's private remote. Confirm Sync works with your real credentials (credential helper or SSH agent).
3. With the real obsidian-git installed and "update submodules" on, set up a submodule and confirm the notice appears. This was only simulated.
4. Judge the look of the view in your own theme, and in a narrow sidebar.
5. Try finishing a throwaway folder with "keep the files", then run an obsidian-git backup and confirm the files are recorded as ordinary files.

## Follow-ups
- Windows CI runs the whole suite and is slow; consider trimming it.
- The repository is private. Visibility was not changed.
- Possible later work: submit to the community directory, more branch tools, and reading obsidian-git's custom `gitDir` more fully.
