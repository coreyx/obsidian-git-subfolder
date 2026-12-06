# Walkthrough: Hide phantom changes

A file that Git lists as modified although its content is identical to the last commit no longer appears in the Changes list or the change count.

## What Was Implemented

### 1. Status
- **`src/core/repo.ts`**: `NestedRepo.status()` makes one extra read-only `git diff --name-only -z` when something claims to be modified in the working tree, and `dropPhantomChanges` removes plain tracked entries that diff does not list. A file that is also staged keeps its staged side. Renames, conflicts, submodules and untracked files are never touched. If the extra call fails the list is shown unfiltered. Nothing is written, and the vault repository is not involved.

### 2. Docs
- **`CHANGELOG.md`**: entry under Unreleased.

## Verification & Test Results

### Automated Tests
`tests/phantom.test.ts`, plus the full suite (405 tests): **Passed**; `tsc` and lint clean.
- The filter drops an unlisted entry and keeps a listed one, keeps the staged side, and leaves other entry kinds alone.
- On a real repository: a phantom note is hidden and the folder reports clean; real edits, new files, deletions and staged changes still show; a failing `git diff` shows the unfiltered list; the repository's index and status are unchanged afterwards.

## Notes
- The stuck state (a stale size in the index with `core.autocrlf` on) could not be recreated reliably in a throwaway repository, so the tests make `git status` report the extra entry. Everything else runs against real Git.
- `update-index --refresh` was tried on the affected repository first and could not clear the state, which is why the plugin hides the entry instead.

## Manual Verification
Open a folder that is stuck this way (a file listed as modified with no textual changes): its Changes list should be empty. Then edit the file for real and confirm it appears.

## Follow-ups
None.
