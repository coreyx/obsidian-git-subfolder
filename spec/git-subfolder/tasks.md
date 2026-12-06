---
status: approved
---

# Implementation Tasks: Git Subfolder

This document defines the implementation plan as a numbered checklist. Each task is linked to one or more acceptance criteria from [`requirements.md`](./requirements.md). The architecture each task builds is in [`design.md`](./design.md), and the stack in [`tech.md`](./tech.md).

Testing follows the full-tier standard: Vitest against real temporary Git repositories, with 70 to 85% line and 60 to 80% branch coverage on new code, and 90 to 100% on the safety-critical code (the parent guard, lock checks, exclude file editing, plan execution and the finish planners). In-app checks use the `obsidian-plugin-testing` skill.

## Task List

### Milestone 1: A safe Git foundation

A TypeScript plugin skeleton builds, and every Git call goes through one guarded, serialized, logged runner with a real-repository test harness.

- [x] **TASK-1: Project skeleton and build**
  - **Associated Acceptance Criteria**: `1.5`
  - **Concrete Steps**:
    1. Create `package.json`, `tsconfig.json` (strict), `esbuild.config.mjs`, `manifest.json` (id `git-subfolder`, name "Git Subfolder", version `0.1.0-beta.1`, `minAppVersion`, `isDesktopOnly: true`, description, author), `versions.json`, `styles.css`, `.gitignore`.
    2. Add ESLint with `typescript-eslint`, the `dev`, `build`, `test`, `lint` and `version` scripts, and an entry `src/main.ts` that loads and unloads cleanly.
    3. Pin dependency versions from the registry. Confirm `npm run build` produces `main.js`.
    4. Add a Vitest config and one passing smoke test.

- [x] **TASK-2: Git runner, queue, log and errors**
  - **Associated Acceptance Criteria**: none (infrastructure used by every later task; behavior is checked through 9.1 to 9.5, 11.2 and 14.9)
  - **Concrete Steps**:
    1. Implement `git/runner.ts`: `execFile` with argument arrays, the environment from design D11, `AbortSignal`, stdin support, timeouts, and process-tree kill on Windows and POSIX. Load Node modules lazily.
    2. Implement `git/queue.ts` (one writer per absolute git dir) and `git/log.ts` (ring buffer, `target` tag, credential and path redaction).
    3. Implement `git/errors.ts` with the `GitError` kinds from D15 and the stderr classification.
    4. Unit-test each against a real `git`, including an argument with spaces and a non-ASCII character, and a cancelled long command.

- [x] **TASK-3: Output parsers**
  - **Associated Acceptance Criteria**: none (infrastructure; exercised by the status, sync and detection criteria)
  - **Concrete Steps**:
    1. Implement pure parsers in `git/parse.ts` for `status --porcelain=v2 --branch -z`, `rev-list --left-right --count`, `submodule status`, `.gitmodules` config lines, `log` with a custom format, and `diff --name-status -z`.
    2. Table-test them with captured real outputs, including renames, conflicts, detached HEAD and paths with special characters.

- [x] **TASK-4: Parent guard and lock checks**
  - **Associated Acceptance Criteria**: `9.2`, `9.3`, `9.4`, `9.5`
  - **Concrete Steps**:
    1. Implement `git/guard.ts` with the typed parent operations and the deny list from design D2.
    2. Implement `git/locks.ts` (index lock, merge, rebase, cherry-pick and revert state through `rev-parse --git-path`), wait once and stop, never delete the lock.
    3. Use `--no-optional-locks` and `GIT_OPTIONAL_LOCKS=0` for read-only calls.
    4. Test: a present `index.lock` stops an operation untouched; a replayed scenario's command log contains no forbidden command; polling creates no `index.lock`; the global git config is byte-identical before and after.

- [x] **TASK-5: Fixture harness**
  - **Associated Acceptance Criteria**: none (test infrastructure)
  - **Concrete Steps**:
    1. Build `tests/fixtures.ts` that creates, in a temp directory, a parent repo, a nested repo, a local bare remote, a second clone acting as "the agent", and a vault offset case (repo above the vault).
    2. Isolate from the user's Git config (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`, fixed identity, `protocol.file.allow=always`).
    3. Provide helpers to snapshot the parent index and config for before/after assertions, and to create paths with spaces and a non-ASCII character.
    4. Skip subtree tests with a clear message when `git subtree` is missing.

### Milestone 2: The plugin knows what each folder is

Environment and folder classification are correct, folders can be registered, and obsidian-git is detected read-only.

- [x] **TASK-6: Environment detection**
  - **Associated Acceptance Criteria**: `1.3`, `1.4`
  - **Concrete Steps**:
    1. Implement `core/paths.ts` (vault absolute path, repo root, vault offset, forward-slash normalization).
    2. Implement `detectEnvironment()`: find `git` (setting, `PATH`, Windows default), its version, `git subtree` availability, parent repo location (none, at root, above).
    3. Show the "git missing" and "subtree missing" states as data the UI can render, with actions disabled accordingly.
    4. Test with `git` removed from `PATH` and with a fixture lacking the subtree command.

- [x] **TASK-7: Folder classification**
  - **Associated Acceptance Criteria**: `1.1`, `1.2`, `10.3`
  - **Concrete Steps**:
    1. Implement `classifyFolder()` exactly as the flow in design D1, returning `kind`, `reasons` and warnings.
    2. Cover every `FolderKind` with a fixture, including an uninitialized submodule, a gitlink without a `.gitmodules` entry, a repo above the vault, and no parent repository.
    3. Test that an obsidian-git style `git add -A && git commit` in the parent does not change the classification of an independent folder, and that it exposes an exposed one.

- [x] **TASK-8: Settings and folder registry**
  - **Associated Acceptance Criteria**: `2.1`, `2.2`, `2.3`, `2.4`
  - **Concrete Steps**:
    1. Implement `settings.ts` with the schema in the design's data model, defaults, `schemaVersion` and load/save.
    2. Implement registry add, remove and rename handling with the rejections for vault root, `.obsidian`, `.git` and nested-in-managed folders.
    3. Implement load-time discovery of submodules from `.gitmodules` that fall inside the vault, offering to add them.
    4. Test persistence across reload, two independent folders, and that removal changes no Git state.

- [x] **TASK-9: obsidian-git probe**
  - **Associated Acceptance Criteria**: `10.1`, `10.2`, `10.5`
  - **Concrete Steps**:
    1. Implement `core/ogit.ts`: detect the plugin, read only `updateSubmodules`, `basePath` and `gitDir` from its `data.json` through the vault adapter, and treat any failure as unknown.
    2. Generate the notices for REQ-10.0.3, 10.0.4, 10.0.7, 10.0.8 and 10.0.9 as data.
    3. Test with a fixture settings file for on, off, absent and malformed. Confirm nothing is ever written to that file.

### Milestone 3: Everyday operations and sync

All three modes can show status, commit, pull, push and sync, with parent safety intact.

- [x] **TASK-10: Status, staging, commit and diff**
  - **Associated Acceptance Criteria**: `4.1`, `4.3`, `4.6`, `11.3`
  - **Concrete Steps**:
    1. Implement `core/repo.ts` status, stage, unstage, discard, diff and commit for a folder's own repository (independent and submodule).
    2. Implement the commit message template and suggestion in `core/commitMessage.ts`, and block empty messages.
    3. Check `user.name` and `user.email` before committing and return the explanation when missing.
    4. Test status after an edit, stage and unstage, discard restoring a file, empty-message refusal, and the missing identity message.

- [x] **TASK-11: Pull, push, branches and conflicts**
  - **Associated Acceptance Criteria**: `4.2`, `4.4`, `4.5`, `11.2`
  - **Concrete Steps**:
    1. Implement fetch, pull (merge or `ff-only`, per design D10), push with upstream setup, branch list, switch and create, and abort merge.
    2. Report conflicted files; never resolve them.
    3. Make credential failures non-interactive and classify them as `Auth`.
    4. Test against a local bare remote: round trip, a conflicting pull, a refused branch switch with a dirty tree, and an unreachable remote that fails fast.

- [x] **TASK-12: Submodule operations**
  - **Associated Acceptance Criteria**: `5.1`, `5.2`, `5.3`, `5.4`
  - **Concrete Steps**:
    1. Implement `core/submodule.ts`: pointer status (recorded vs HEAD, dirty pointer, initialized, detached), update parent pointer (stage only the path, optional scoped commit), update from remote, init and sync, check out the tracked branch.
    2. Warn when the submodule's HEAD is not on its remote before the parent pointer is committed or pushed.
    3. Test that pointer update stages exactly the submodule path with other staged parent files untouched, an uninitialized clone, the unpushed warning and the detached HEAD fix.

- [x] **TASK-13: Subtree operations**
  - **Associated Acceptance Criteria**: `6.1`, `6.2`, `6.3`, `6.4`, `9.1`
  - **Concrete Steps**:
    1. Implement `core/subtree.ts`: stored remote, branch and squash; pull and push through the guard; the whole-tree clean check and file listing from design D5; unpushed count or "unknown".
    2. Implement scoped parent commit per design D3 (`--only` with a NUL-separated pathspec list on stdin), and the scoped status, stage and restore.
    3. Test with a local remote: pull brings a commit, push publishes, both are blocked on a dirty parent with the right explanation, a non-fast-forward push explains pull first. Confirm that other staged parent files remain byte-identical in the index after a subtree commit.
    4. Verify and record whether `subtree push` also refuses on a dirty tree (design D5); adjust the check if it does not.

- [x] **TASK-14: Sync, incoming changes and auto-fetch**
  - **Associated Acceptance Criteria**: `14.1`, `14.2`, `14.3`, `14.4`, `14.5`, `14.7`, `14.8`, `14.9`
  - **Concrete Steps**:
    1. Implement `RepoService.sync()` (fetch, pull, push, stop before push on conflict, one summary) and `incoming()` (commits and changed files for `HEAD..@{upstream}`), with progress and cancel.
    2. Implement `FolderStore` auto-fetch (interval, on view open, on window focus), the behind counts, the once-per-change notice flag, "pull when safe" and `syncAll()` that continues past failures.
    3. Add the submodule post-sync pointer follow-up (offer or auto per setting).
    4. Test each criterion with a second clone acting as the agent, including that auto-fetch changes no working-tree file, cancel leaves no `git` process, and a conflict leaves the remote unchanged.

### Milestone 4: Setup, finish and repair

The plans for every mode, source and outcome exist, run through one executor, and are proven on fixtures.

- [x] **TASK-15: Plan model, executor and archive**
  - **Associated Acceptance Criteria**: `7.2`, `7.3`, `7.6`, `8.4`
  - **Concrete Steps**:
    1. Implement `core/plan.ts` types, the preflight checks shared by planners, and `executePlan()` that runs in order, stops at the first failure and returns done / failed / not run.
    2. Implement `core/archive.ts` (archive location outside the vault and repo root, standalone repo for an absorbed submodule, manifest) and the rule that a destructive step needs a prior archive of the same path or an explicit decline.
    3. Test: cancelling at the plan screen changes nothing, a failure injected at step N stops there with an accurate report, and the archive exists before any delete step.

- [x] **TASK-16: Exclude file editing**
  - **Associated Acceptance Criteria**: `9.8`, `10.4`
  - **Concrete Steps**:
    1. Implement `core/exclude.ts`: resolve `info/exclude` through `rev-parse --git-path`, escape pattern characters, add exactly one line, remove exactly that line, support `.gitignore` as the alternative, and preserve every other line and the file's line endings.
    2. Show the exact change before applying it, and record the line in the registry.
    3. Test with a file lacking a trailing newline, CRLF, duplicate lines, a worktree, and paths with spaces, `#`, `!` and a non-ASCII character.

- [x] **TASK-17: Setup planners**
  - **Associated Acceptance Criteria**: `7.1`, `7.4`, `7.5`, `7.7`, `10.6`
  - **Concrete Steps**:
    1. Implement `plans/setup.ts` for the three modes and sources in design D7, including the offer to initialize a missing parent, the default-branch lookup, the non-empty clone route, and the `.gitignore` match detection.
    2. Ensure independent setup makes no parent commit and removes a tracked folder from the parent index only after confirmation, leaving files on disk.
    3. Test all nine combinations on fixtures, that no file is lost, that `git status` agrees with the plan, that a no-parent vault works after initialization, and that an obsidian-git style parent commit afterwards excludes an independent folder.

- [x] **TASK-18: Finish planners**
  - **Associated Acceptance Criteria**: `8.1`, `8.2`, `8.3`, `8.5`, `8.6`, `8.7`
  - **Concrete Steps**:
    1. Implement `plans/finish.ts` for each mode and outcome in design D9, including the unpushed, uncommitted and stash warnings and the typed confirmation for removal.
    2. Complete the submodule removal path (deinit, index-only removal, `.gitmodules` and `.git/config` sections, `.git/modules`, gitfile) without creating a parent commit unless the option is ticked.
    3. Test that after "keep the files" a following `git add -A && git commit` records plain files with no warning in all modes, that "remove" leaves no remnant and that `git submodule status` and `git fsck` are clean.

- [x] **TASK-19: Exposed nested repository repair**
  - **Associated Acceptance Criteria**: `9.6`, `9.7`
  - **Concrete Steps**:
    1. Implement the one-click "Make independent" fix (exclude line and, when needed, index-only removal) for an exposed repository.
    2. Implement detection and repair of a gitlink staged or committed in the parent without a `.gitmodules` entry, leaving the nested repository untouched.
    3. Test that after the fix a whole-parent `git add -A` leaves the folder out, and that a broken gitlink is repaired and the index no longer lists the path.

### Milestone 5: The interface

Everything above is reachable from a clear, accessible interface with the entry points the requirements list.

- [ ] **TASK-20: Main view**
  - **Associated Acceptance Criteria**: `3.4`, `3.5`, `4.1`
  - **Concrete Steps**:
    1. Implement `ui/view.ts` per the layout in the design: folder selector, mode badge, header with the Sync button and counts, banners, branch line, mode card, Incoming list with per-file diffs, change list, commit box, Pull and Push.
    2. Implement the empty state that leads into the setup wizard.
    3. Subscribe to `FolderStore` events and debounced vault events; use Obsidian theme variables only.
    4. Make controls keyboard-operable with accessible names, and states non-colour-only.

- [ ] **TASK-21: Entry points and commands**
  - **Associated Acceptance Criteria**: `3.1`, `3.2`, `3.3`, `14.6`
  - **Concrete Steps**:
    1. Register the ribbon icon (opens the view, context menu with "Sync all"), the commands (open, add folder, commit, pull, push, refresh, sync active, sync all, fetch all, pull active, push active), the file-explorer folder context item, and the optional status-bar item that syncs on click.
    2. Define "active folder" (folder of the open note, else last selected).
    3. On unload abort running operations, clear timers and event refs, and detach views.

- [ ] **TASK-22: Setup and finish wizards**
  - **Associated Acceptance Criteria**: `7.1`, `7.5`, `8.3`
  - **Concrete Steps**:
    1. Implement `ui/wizard.ts` and `ui/planView.ts`: one question per step, Back and Next, the three goals with tradeoffs, source choice, preflight results, and the plan screen with an expandable Commands block per step.
    2. Implement the finish wizard with the two headline outcomes, the secondary choices, the warnings about parent history, and typed confirmation for removal.
    3. Show the run progress and the final done / failed / not run report with the archive location.

- [ ] **TASK-23: Settings tab and diagnostics**
  - **Associated Acceptance Criteria**: `11.1`, `11.4`
  - **Concrete Steps**:
    1. Implement `ui/settingsTab.ts` with every setting in REQ-11.0.1 and the sync settings (auto-fetch interval, notify, pull when safe, pointer follow-up, pull strategy, backup directory).
    2. Implement "Copy diagnostics" with versions, modes, vault-relative paths and credential-free URLs.
    3. Test settings apply without a restart, and that diagnostics contain no absolute path and no URL userinfo.

### Milestone 6: Verified and released

The plugin passes in a real Obsidian, meets the quality targets, and a BRAT-installable prerelease exists.

- [ ] **TASK-24: In-app verification**
  - **Associated Acceptance Criteria**: `3.1`, `3.5`, `10.1`, `12.3`, `12.4`
  - **Concrete Steps**:
    1. Use the `obsidian-plugin-testing` skill with a throwaway vault and Obsidian instance: load the plugin, open the view from the ribbon, add a folder, run a sync against a local remote, run each wizard on a fixture folder.
    2. Check light and dark themes, keyboard operation, accessible names, and that disabling the plugin leaves no `git` process or interval.
    3. Run once without obsidian-git installed and once with it installed with "update submodules" on, and check the notices.
    4. Record anything that cannot be automated as exact manual steps for the walkthrough.

- [ ] **TASK-25: Quality gates**
  - **Associated Acceptance Criteria**: `12.1`, `12.2`, `9.5`
  - **Concrete Steps**:
    1. Run the full suite with coverage and meet the targets in the testing standards, raising tests where critical code falls short.
    2. Measure status refresh time on a parent with several thousand files and confirm the editor stays responsive.
    3. Run the fixture suite on a path with spaces and a non-ASCII character on Windows, and in CI on Linux. Confirm global git config is unchanged after the run.
    4. Run lint, type check and build with no errors.

- [ ] **TASK-26: Docs, license, versioning and CI**
  - **Associated Acceptance Criteria**: `13.1`, `13.4`
  - **Concrete Steps**:
    1. Write `README.md` (what it is, the three modes and when to use each, BRAT install, requirements, the subtree clean-tree limit, obsidian-git notes, known limits) and `LICENSE` (MIT, the user's full name in the copyright line).
    2. Add the `version` script that updates `manifest.json`, `package.json` and `versions.json` together.
    3. Add the GitHub Actions workflow from tech.md: on a tag, install, lint, test, build, verify tag equals both versions, create a prerelease with `main.js`, `manifest.json` and `styles.css`.
    4. Add `CHANGELOG.md`. Validate `manifest.json` fields.

- [ ] **TASK-27: Release the BRAT beta**
  - **Associated Acceptance Criteria**: `13.2`, `13.3`, `13.5`
  - **Concrete Steps**:
    1. Run the full verification and the pre-publish privacy scan over every commit message and diff for absolute paths, usernames, non-noreply emails and credentials. Stop and ask if anything is found.
    2. Check `git config user.email` is the GitHub noreply address, push `main`, tag `0.1.0-beta.1` (no leading `v`) equal to the manifest version, and let CI (or `gh release create --prerelease` if CI is unavailable) publish the release with exactly the three assets.
    3. Download the assets into a clean test vault and confirm the plugin loads with no console errors.
    4. Tell the user the repository is private, so BRAT needs a GitHub token, without changing visibility, and give the BRAT install steps.
