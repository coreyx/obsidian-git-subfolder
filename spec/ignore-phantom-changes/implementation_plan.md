---
status: approved
---

# Hide "modified" files that have no real changes

Git sometimes lists a tracked file as modified when its content is identical to the last commit, for example when its cached size is stale after a line-ending conversion. The Changes list then shows a file with "No textual changes to show." This hides those phantom entries, so the list shows only real changes.

## User Review Required

> [!NOTE]
> This only hides entries from the Changes list and the change count. It never runs `update-index`, `add` or any other command that writes, and it never touches the parent (vault) repository, whose deny list already forbids `update-index`. An earlier trial showed `update-index --refresh` cannot clear this state anyway.

> [!NOTE]
> A file whose only difference is its line endings is still shown when git itself sees that difference. Only entries that `git diff` reports as having no change at all are hidden.

## Open Questions

None at this time.

## Proposed Changes

### Core

#### [MODIFY] `src/core/repo.ts`
- [x] **TASK-1:** In `NestedRepo.status()`, after parsing, run one read-only `git diff --name-only -z` and drop every unstaged, tracked, ordinary (not renamed, not conflicted, not a submodule) entry whose path is not in its output. Entries that are also staged keep their staged side. If the extra call fails, show the unfiltered list rather than hiding anything. Document why in the code.
- [x] **TASK-2:** Make `ahead`/clean-state logic and the change count use the filtered list, so a folder with only phantom entries shows as clean.

#### [NEW] `tests/phantom.test.ts`
- [x] **TASK-3:** With real temporary repositories, reproduce the state (commit an LF file, rewrite it with identical content and a different cached size or timestamp, with `core.autocrlf=true`), and check that it is hidden; a real edit, a staged change, a deleted file, an untracked file and a conflict are still listed; and a failing `git diff` leaves the list unchanged.

### Docs

#### [MODIFY] `CHANGELOG.md`
- [x] **TASK-4:** Add an entry under Unreleased.

## Verification Plan

### Automated Tests
`tests/phantom.test.ts` plus the full suite, `tsc` and lint.

### Manual Verification
1. In a scratch vault, put a repo with `core.autocrlf=true` in the stale state: a file that Git lists as modified but whose diff is empty. The Changes list shows no entry for it and says everything is committed.
2. Edit that file for real: it appears.
