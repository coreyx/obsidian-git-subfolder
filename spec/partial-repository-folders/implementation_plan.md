---
status: approved
---

# Include only part of a repository

Lets a managed folder hold only chosen folders and files of a remote repository, for example the `docs/` folder and `README.md` of a code repository, instead of the whole thing. It uses Git's sparse checkout: the folder is still a normal clone, but only the chosen paths are written to disk, so only they appear in the vault. The SpecDevShip folders (`spec`, `analysis`, `investigations`, `pre-production`) are included automatically, by default.

## User Review Required

> [!IMPORTANT]
> **Where the files land.** A sparse checkout keeps the repository's own paths. Including `docs/` from a repository cloned into `Code/` puts the notes at `Code/docs/…`, not at `Code/…`. Getting them at the top of a folder (so `Docs/a.md` is `docs/a.md` in the repository) is not possible with a sparse checkout; it needs `git subtree split`, which makes a one-way copy. This plan does not do that. Because the folder is a plain clone, the vault paths and repository paths stay the same, so link repair and the other features need no path translation.

> [!IMPORTANT]
> **Independent mode only in this version.** A subtree always brings in the whole remote tree, and a submodule's pointer in the vault repository covers the whole repository, so a partial submodule would mean something different from what the pointer records. Both stay whole-repository. A partial folder is Independent: kept out of the vault's own history through the exclude file, like any other Independent folder.

> [!NOTE]
> **What stays on your disk.** Files outside the chosen folders are not written. The repository's history is still downloaded. Optionally (the plan's default, see Open Questions) the clone also skips downloading the contents of files outside the chosen folders, which saves a lot on a large code repository; if the server does not support that, the plugin falls back to a normal download and says so.

> [!NOTE]
> **History lists follow the chosen folders.** The Incoming list, the "latest commit" lines and the link check after a pull look only at the chosen folders, so a code repository's busy history does not drown out the documentation commits. **Sync** still pulls the whole branch, which is what Git does; the files outside the chosen folders just are not written.

> [!NOTE]
> **Files, not just folders.** An entry can be a folder (`docs`) or a single file at any depth (`README.md`, `CHANGELOG.md`, `RELEASE_NOTES.md`). Git's pattern mode matches both with the same pattern, and it only brings in what you name, so the rest of the repository's root (`LICENSE`, package files) stays out. The wizard shows these three file names as examples. A name that does not exist in the repository is harmless: it simply matches nothing until it appears.

> [!NOTE]
> **SpecDevShip folders.** A checkbox, on by default, adds `spec`, `analysis`, `investigations` and `pre-production` to the chosen paths. Because a pattern for a folder that does not exist yet matches nothing, this covers folders the repository has now and ones it gets later: they appear after the pull that brings them in. It is a normal checkbox you can untick, in the wizard and in **Change included folders…**. The "included" note shows them as "+ SpecDevShip folders" rather than listing four names.

## Decisions (answered)

1. Root files: only what you name (see above), not all of them.
2. Skipping the download of other files' contents: a checkbox, on by default, with an automatic fallback.
3. Changing the chosen paths later is included (TASK-4, TASK-6).
4. Several entries are supported, one per line.

## Proposed Changes

### Core

#### [NEW] `src/core/sparse.ts`
- [x] **TASK-1:** Pure helpers, tested in `tests/sparse.test.ts`. `SPECDEVSHIP_FOLDERS` is the four folder names. `normalizeSparsePaths(text)` splits a list (one per line or comma-separated) of folders and files, trims, removes a leading or trailing `/`, drops duplicates, and rejects anything unsafe: empty, `..` or `.` segments, a path starting with `.git`, backslashes, glob characters (`* ? [ ]`), leading `!` or `#`, or a path inside another listed path (it keeps the outer one). It returns the clean list and a message for each rejected entry. `sparsePatterns(paths, includeSpecDevShip)` returns the anchored pattern lines (`/docs`, `/README.md`, and the four SpecDevShip folders when asked), each written without a trailing slash so it matches a file or a folder. `splitSparse(patterns)` separates a list read back from Git into the user's entries and whether all four SpecDevShip folders are present. `parseSparseList(output)` reads `git sparse-checkout list` into repository paths. `pathspecs(paths)` returns pathspec arguments written so a folder name is never read as a Git option or a wildcard.

#### [MODIFY] `src/core/plans/setup.ts`
- [x] **TASK-2:** `SetupSpec` gains `sparse?: { paths: string[]; partial: boolean; specdevship: boolean }`, allowed only with mode `independent` and source `url`. The plan clones with `--no-checkout` (adding `--filter=blob:none` when `partial` is on), runs `git sparse-checkout set --no-cone` with the patterns, then checks out the branch, then verifies at least one of the entries you named (not counting the automatic SpecDevShip folders) exists in the checkout and fails with a plain message naming the missing ones if none do. If the clone rejects the filter, the step retries without it and records that in its report. Preflight adds: Git can do sparse checkout (version check), the paths are valid, and the mode and source are allowed. The review page shows each command exactly, as for every other plan. Tests build a plan against a real local remote and check: only chosen folders and files on disk, nothing outside (a root `LICENSE` stays out while a named `README.md` is in), a SpecDevShip folder that is not in the remote yet and appears after a later pull, a missing folder reported, a refused combination (submodule or subtree with `sparse`), and the exclude line still written.

#### [MODIFY] `src/core/repo.ts`
- [x] **TASK-3:** `NestedRepo.sparsePaths()` returns the chosen folders when sparse checkout is on, or `undefined` (reads `core.sparseCheckout` and `git sparse-checkout list`; no stored copy, so a repository set up by hand is recognized too). `incoming`, `latestCommits`, `changesBetween` and the behind count shown to the user take an optional list of paths and restrict their `git log`/`git diff` to it with a `--` pathspec; the store passes the list when there is one. `status` needs no change: files outside the checkout are marked skip-worktree and Git does not list them. Tests with real sparse repositories cover: status excludes files outside, an upstream commit that changes only outside paths is not listed as incoming, a commit that changes both lists only the inside files, a pull materializes new inside files and no outside ones, and `changesBetween` ignores outside renames.
- [x] **TASK-4:** `NestedRepo.setSparsePaths(paths)` changes the chosen folders (`git sparse-checkout set --no-cone …`). It refuses, with a message, when a folder being removed has uncommitted changes, and returns which paths were added and removed. Tests cover adding, removing, and refusing with a dirty file.

### Interface

#### [MODIFY] `src/ui/wizard.ts`
- [ ] **TASK-5:** On the source step, when the mode is Independent and the source is a remote address, a new choice "Only part of the repository" asks for the folders and files (a multi-line box with `docs`, `README.md`, `CHANGELOG.md`, `RELEASE_NOTES.md` shown as examples, validated live with the messages from `normalizeSparsePaths`), a checkbox "Also include the SpecDevShip folders (spec, analysis, investigations, pre-production)" (on),  and a checkbox "Skip downloading other files' contents" (default per Open Question 2). The wizard says in one line where the files will appear ("docs/ will be at `<folder>/docs/`"). The review step shows the commands from TASK-2.

#### [MODIFY] `src/ui/view.ts`, `src/ui/actions.ts`
- [ ] **TASK-6:** A folder with sparse checkout shows a small "Only: docs, README.md (+ SpecDevShip folders)" note on its branch line, and the "…" menu gains **Change included folders…**, which opens a text box with the current list and the SpecDevShip checkbox, validates it, and applies it with `setSparsePaths`. The Incoming and latest-commit labels say "in the included folders". Hidden entirely for folders that are not sparse.

#### [MODIFY] `src/core/store.ts`, `src/core/diagnostics.ts`
- [ ] **TASK-7:** The store passes `sparsePaths()` to the scoped calls and adds `sparse: string[] | undefined` to the folder snapshot. Diagnostics adds "Partial checkout: yes/no" per folder, with no folder names beyond the vault-relative paths already shown. Tests in `tests/store.test.ts` cover a sparse snapshot and the unscoped default.

#### [MODIFY] `README.md`, `CHANGELOG.md`, `docs/getting-started.md`, `docs/troubleshooting.md`
- [ ] **TASK-8:** Document the option: when to use it, where files land, Independent only, the optional download saving, changing the folders, and how to turn a partial folder into a full one (a short troubleshooting entry: `git sparse-checkout disable` in a terminal). CHANGELOG entry under Unreleased.

## Verification Plan

### Automated Tests
`tests/sparse.test.ts` (the pure helpers) and the new cases in the existing repository, plan and store suites, run against real temporary repositories. The full suite, `tsc` and lint must pass.

### Manual Verification (in a throwaway Obsidian, run by me)
1. Create a code repository with `docs/`, `code/`, a root `README.md`, `CHANGELOG.md` and `LICENSE`, and a `spec/` folder, on a local remote. Use the wizard: Independent, from a remote address, "Only part of the repository", entries `docs`, `README.md`, `CHANGELOG.md`, SpecDevShip checkbox on. Confirm the review page lists the commands, and that afterwards only `docs/`, `spec/`, `README.md` and `CHANGELOG.md` exist on disk (no `code/`, no `LICENSE`).
   Then push an `analysis/` folder from another clone and confirm it appears after the next sync.
2. Edit a note in `docs/`, commit and sync. Confirm the commit contains only that file and the push succeeds.
3. From another clone, push one commit that changes only `code/` and one that changes `docs/`. Confirm only the second appears in Incoming, Sync pulls both, and `code/` still does not appear on disk.
4. Move a note inside `docs/` upstream, pull, and confirm the link check and repair work with vault paths as before.
5. Use **Change included folders…** to add `code`, then remove it again. Confirm it refuses while a file in a folder being removed has uncommitted changes.
6. Adopt a repository that was already set up with sparse checkout by hand, and confirm the "Only: …" note appears with no extra setup.
7. Try a remote whose server rejects the file-contents filter (a plain local path) and confirm the fallback message and a working folder.
