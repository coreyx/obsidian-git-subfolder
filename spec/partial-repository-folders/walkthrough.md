# Walkthrough: Include only part of a repository

A managed folder can now hold only chosen folders and files of a remote repository (Git sparse checkout), for example `docs/` and `README.md` of a code repository, with the SpecDevShip folders optionally included automatically.

## What Was Implemented

### 1. Core
- **`src/core/sparse.ts`**: validates and cleans the entries (folders or files, no unsafe names), builds the anchored patterns (`/docs`, `/README.md`, plus the SpecDevShip folders), reads Git's list back, and makes literal pathspecs.
- **`src/core/plans/setup.ts`**: `SetupSpec.sparse`; a clone with nothing checked out (optionally without other files' contents, falling back automatically), `sparse-checkout set --no-cone`, then checkout, with a check that at least one named entry exists. Preflight allows only Independent mode cloned from a remote address into an empty folder, with valid entries and Git 2.25 or newer.
- **`src/core/repo.ts`**: `sparsePaths()` (read from Git, so a hand-made sparse repository counts), history queries (`incoming`, `latestCommits`, `changesBetween`) limited to the included paths, and `setSparsePaths` which refuses when something being hidden has uncommitted changes.
- **`src/core/store.ts`, `src/core/diagnostics.ts`**: snapshots carry `sparse` and how many waiting commits touch the included paths; diagnostics only says "partial checkout".

### 2. Interface
- **`src/ui/wizard.ts`**: "Include only part of the repository" with a folders-and-files box (live validation), the SpecDevShip choice and the skip-contents choice.
- **`src/ui/sparseEdit.ts`, `src/ui/actions.ts`, `src/ui/view.ts`**: "Change included folders…", an "Only: …" note on the branch line, and "behind N (M in the included folders)".
- **`README.md`, `CHANGELOG.md`, `docs/`**: documented.

## Verification & Test Results

### Automated Tests
Full suite, `tsc` and lint: **Passed** (482 tests), including `tests/sparse.test.ts`, `tests/sparseSetup.test.ts` (only named paths on disk; `LICENSE` and `code/` absent; a SpecDevShip folder that appears later arrives on pull; missing names fail clearly; other modes, unsafe names, nothing chosen and a non-empty folder are blocked), `tests/sparseRepo.test.ts` (status, scoped incoming, scoped latest and changes, pulls write only included files, changing the list, refusal with uncommitted changes) and the store and diagnostics cases.

### In a throwaway Obsidian 1.13.7
- Wizard end to end for `docs`, `README.md`, `CHANGELOG.md` with the SpecDevShip box on: only those and `spec` on disk, vault repository unchanged apart from its own files: **Passed**. A bad entry shows its reason and disables Next: **Passed**.
- Upstream commit touching only `code/`: shows "behind 1 (0 in the included folders)", Incoming empty: **Passed**. A commit touching `docs/` and a new `analysis/` folder: Sync brought both in, `code/` stayed absent: **Passed**.
- Change included folders: adding `code` wrote it; removing `docs` while it had an uncommitted change was refused with a notice and changed nothing; invalid input disabled Apply: **Passed**.

## Manual Verification
1. Try a real GitHub or Forgejo remote with "Skip downloading the contents of other files" on, to confirm the server supports it (the local test remote cannot).
2. Adopt a repository you set up by hand with `git sparse-checkout`, and confirm the "Only: …" note appears.

## Follow-ups
- The Sync result's file count ("Pulled 2 commits (3 files)") counts files outside the included paths too.
- Submodule and subtree folders stay whole-repository.
