---
status: draft
---

# Include only part of a repository

Lets a managed folder hold only chosen folders of a remote repository, for example the `docs/` folder of a code repository, instead of the whole thing. It uses Git's sparse checkout: the folder is still a normal clone, but only the chosen paths are written to disk, so only they appear in the vault.

## User Review Required

> [!IMPORTANT]
> **Where the files land.** A sparse checkout keeps the repository's own paths. Including `docs/` from a repository cloned into `Code/` puts the notes at `Code/docs/…`, not at `Code/…`. Getting them at the top of a folder (so `Docs/a.md` is `docs/a.md` in the repository) is not possible with a sparse checkout; it needs `git subtree split`, which makes a one-way copy. This plan does not do that. Because the folder is a plain clone, the vault paths and repository paths stay the same, so link repair and the other features need no path translation.

> [!IMPORTANT]
> **Independent mode only in this version.** A subtree always brings in the whole remote tree, and a submodule's pointer in the vault repository covers the whole repository, so a partial submodule would mean something different from what the pointer records. Both stay whole-repository. A partial folder is Independent: kept out of the vault's own history through the exclude file, like any other Independent folder.

> [!NOTE]
> **What stays on your disk.** Files outside the chosen folders are not written. The repository's history is still downloaded. Optionally (the plan's default, see Open Questions) the clone also skips downloading the contents of files outside the chosen folders, which saves a lot on a large code repository; if the server does not support that, the plugin falls back to a normal download and says so.

> [!NOTE]
> **History lists follow the chosen folders.** The Incoming list, the "latest commit" lines and the link check after a pull look only at the chosen folders, so a code repository's busy history does not drown out the documentation commits. **Sync** still pulls the whole branch, which is what Git does; the files outside the chosen folders just are not written.

## Open Questions

1. **Root files (README, package files).** Git's recommended "cone" mode always includes files at the top of the repository as well as the chosen folders. The plan uses the pattern mode instead, so *only* the chosen folders appear in your vault. Git describes that mode as less preferred but it is fully supported. Is "only the chosen folders" what you want, or would you rather have the root files too? The plan assumes only the chosen folders.
2. **Skip downloading file contents outside the folder** (Git's partial clone): on by default as a checkbox in the wizard, or off by default? The plan assumes on, with an automatic fallback.
3. **Changing the chosen folders later** is included (TASK-5) so you do not have to use a terminal. Say if you would rather leave it for a later version.
4. **More than one folder**, such as `docs/` and `design/`, is supported by listing one folder per line. Say if one is enough.

## Proposed Changes

### Core

#### [NEW] `src/core/sparse.ts`
- [ ] **TASK-1:** Pure helpers, tested in `tests/sparse.test.ts`. `normalizeSparsePaths(text)` splits a list (one per line or comma-separated), trims, removes a leading or trailing `/`, drops duplicates, and rejects anything unsafe: empty, `..` or `.` segments, a path starting with `.git`, backslashes, glob characters (`* ? [ ]`), leading `!` or `#`, or a path inside another listed path (it keeps the outer one). It returns the clean list and a message for each rejected entry. `sparsePatterns(paths)` returns the anchored pattern lines (`/docs/`). `parseSparseList(output)` reads `git sparse-checkout list` into repository paths. `pathspecs(paths)` returns pathspec arguments written so a folder name is never read as a Git option or a wildcard.

#### [MODIFY] `src/core/plans/setup.ts`
- [ ] **TASK-2:** `SetupSpec` gains `sparse?: { paths: string[]; partial: boolean }`, allowed only with mode `independent` and source `url`. The plan clones with `--no-checkout` (adding `--filter=blob:none` when `partial` is on), runs `git sparse-checkout set --no-cone` with the patterns, then checks out the branch, then verifies at least one chosen path exists in the checkout and fails with a plain message naming the missing folders if none do. If the clone rejects the filter, the step retries without it and records that in its report. Preflight adds: Git can do sparse checkout (version check), the paths are valid, and the mode and source are allowed. The review page shows each command exactly, as for every other plan. Tests build a plan against a real local remote and check: only chosen folders on disk, nothing outside, a missing folder reported, a refused combination (submodule or subtree with `sparse`), and the exclude line still written.

#### [MODIFY] `src/core/repo.ts`
- [ ] **TASK-3:** `NestedRepo.sparsePaths()` returns the chosen folders when sparse checkout is on, or `undefined` (reads `core.sparseCheckout` and `git sparse-checkout list`; no stored copy, so a repository set up by hand is recognized too). `incoming`, `latestCommits`, `changesBetween` and the behind count shown to the user take an optional list of paths and restrict their `git log`/`git diff` to it with a `--` pathspec; the store passes the list when there is one. `status` needs no change: files outside the checkout are marked skip-worktree and Git does not list them. Tests with real sparse repositories cover: status excludes files outside, an upstream commit that changes only outside paths is not listed as incoming, a commit that changes both lists only the inside files, a pull materializes new inside files and no outside ones, and `changesBetween` ignores outside renames.
- [ ] **TASK-4:** `NestedRepo.setSparsePaths(paths)` changes the chosen folders (`git sparse-checkout set --no-cone …`). It refuses, with a message, when a folder being removed has uncommitted changes, and returns which paths were added and removed. Tests cover adding, removing, and refusing with a dirty file.

### Interface

#### [MODIFY] `src/ui/wizard.ts`
- [ ] **TASK-5:** On the source step, when the mode is Independent and the source is a remote address, a new choice "Only part of the repository" asks for the folders (a multi-line box, validated live with the messages from `normalizeSparsePaths`) and a checkbox "Skip downloading other files' contents" (default per Open Question 2). The wizard says in one line where the files will appear ("docs/ will be at `<folder>/docs/`"). The review step shows the commands from TASK-2.

#### [MODIFY] `src/ui/view.ts`, `src/ui/actions.ts`
- [ ] **TASK-6:** A folder with sparse checkout shows a small "Only: docs" note on its branch line, and the "…" menu gains **Change included folders…**, which opens a text box with the current list, validates it, and applies it with `setSparsePaths`. The Incoming and latest-commit labels say "in the included folders". Hidden entirely for folders that are not sparse.

#### [MODIFY] `src/core/store.ts`, `src/core/diagnostics.ts`
- [ ] **TASK-7:** The store passes `sparsePaths()` to the scoped calls and adds `sparse: string[] | undefined` to the folder snapshot. Diagnostics adds "Partial checkout: yes/no" per folder, with no folder names beyond the vault-relative paths already shown. Tests in `tests/store.test.ts` cover a sparse snapshot and the unscoped default.

#### [MODIFY] `README.md`, `CHANGELOG.md`, `docs/getting-started.md`, `docs/troubleshooting.md`
- [ ] **TASK-8:** Document the option: when to use it, where files land, Independent only, the optional download saving, changing the folders, and how to turn a partial folder into a full one (a short troubleshooting entry: `git sparse-checkout disable` in a terminal). CHANGELOG entry under Unreleased.

## Verification Plan

### Automated Tests
`tests/sparse.test.ts` (the pure helpers) and the new cases in the existing repository, plan and store suites, run against real temporary repositories. The full suite, `tsc` and lint must pass.

### Manual Verification (in a throwaway Obsidian, run by me)
1. Create a code repository with `docs/`, `code/` and a root `README.md` on a local remote. Use the wizard: Independent, from a remote address, "Only part of the repository", folder `docs`. Confirm the review page lists the commands, and that afterwards only `<folder>/docs/…` exists on disk.
2. Edit a note in `docs/`, commit and sync. Confirm the commit contains only that file and the push succeeds.
3. From another clone, push one commit that changes only `code/` and one that changes `docs/`. Confirm only the second appears in Incoming, Sync pulls both, and `code/` still does not appear on disk.
4. Move a note inside `docs/` upstream, pull, and confirm the link check and repair work with vault paths as before.
5. Use **Change included folders…** to add `code`, then remove it again. Confirm it refuses while a file in a folder being removed has uncommitted changes.
6. Adopt a repository that was already set up with sparse checkout by hand, and confirm the "Only: …" note appears with no extra setup.
7. Try a remote whose server rejects the file-contents filter (a plain local path) and confirm the fallback message and a working folder.
