# Walkthrough: Run about 50 active folders comfortably, and archive the rest

The plugin now limits and spreads out its Git work so about 50 active folders stay responsive, and projects that are not in development can be archived: the plugin stops managing them, and optionally their files leave the vault, replaced by a note with links to the remote.

## What Was Implemented

### 1. Performance
- **`src/git/limiter.ts`, `src/git/runner.ts`**: a global limit on running Git processes (setting *Parallel Git commands*, default 6, 1 to 16). Commands wait in order; the command's own timeout starts when it starts; a cancelled command that is still waiting never starts.
- **`src/core/store.ts`, `src/main.ts`**: `refreshSome` re-reads only named folders, so an edit refreshes its own folder; `refreshStale` lets the slow timer read the folders read longest ago, a batch at a time, skipping recent ones.
- **`src/core/store.ts`**: `fetchAll` runs three folders at a time, at most two per server, the folder fetched longest ago first, with a random pause before each automatic fetch; a round does not start while the previous one is running.
- **`src/core/attention.ts`, `src/ui/switcher.ts`, `src/ui/view.ts`**: **Switch folder…** (fuzzy search with each folder's state) and state markers in the folder list, with folders that need attention first.

### 2. Archive
- **`src/settings.ts`**: `archived` records (the folder entry, remote address without credentials, branch, last commit, included paths, date), validated on load.
- **`src/core/archiveProject.ts`**: `archiveCheck` (removal only for independent folders with nothing uncommitted, no conflicts, no unpublished commits, no stashes, a remote that answers), `archiveProject` (copy to the backup folder first, then delete, then write the note, then update the list), `restoreProject` (relist a kept folder, or clone a removed one again through the existing setup plan, keeping its included paths and any text the user wrote in the note), `refreshArchiveNotes`.
- **`src/core/archiveNote.ts`**: the note's marked section (remote, branch, last commit and pull-request links, included paths, how to restore), with text from the remote made safe for Markdown; only the marked section is rewritten.
- **`src/ui/archiveDialog.ts`, `src/ui/view.ts`, `src/ui/actions.ts`, `src/main.ts`**: **Archive…** in the "…" menu, an **Archived (N)** section with **Restore**, the command **Restore archived project…**. Archived folders leave the active list, so refresh, fetch, Sync all, the link monitors and the status bar skip them.

TASK-9 (the note module) was built before TASK-8 because archiving writes the note.

## Verification & Test Results

### Automated Tests
Full suite: **518 passed, 2 skipped** (the two benchmarks, which run only with `BENCH=1`), with type-check and lint clean.
- Limiter: never more than the limit at once, in order, an aborted waiter never starts, raising the limit starts waiters; a runner with limit 2 stays at 2 or fewer across ten commands and cancels a waiting one: **Passed**.
- Refresh only some folders, stale-first batches, fetch parallelism and per-server limits, stalest-first order, no overlapping rounds: **Passed**.
- 12 real repositories read with a limit of 3 never exceeded 3 at once; one folder's refresh took a fraction of the commands of reading all 8: **Passed**.
- Attention ordering: **Passed**.
- Archive checks (changes, unpushed commit, stash, unreachable remote, no remote, not independent), records without paths or credentials, settings round trip: **Passed**.
- Archive and restore on real repositories: keep leaves everything; removal copies to backups, leaves only the note, vault repository unchanged; restore re-clones with the same included paths and keeps the user's text; refusal changes nothing; restore over other files is refused: **Passed**.
- Note text: links for known servers, plain text for unknown ones, a local-path remote is not written out, a hostile commit subject cannot add links, HTML or list items; only the marked section is rewritten: **Passed**.

### Benchmark (`BENCH=1 npx vitest run tests/scale.test.ts -t benchmark`)
Real repositories on this Windows machine, limit none versus 6. Some other test runs overlapped, so treat times as rough.

| Folders | Limit | Read all | Most processes at once | Read one folder | Fetch all |
|---|---|---|---|---|---|
| 50 | none | 5.8 s | 50 | 0.26 s | 13.2 s |
| 50 | 6 | 6.5 s | 6 | 0.35 s | 16.6 s |
| 200 | none | 25.6 s | 200 | 0.93 s | 47.2 s |
| 200 | 6 | 22.4 s | 6 | 0.21 s | 65.1 s |

The limit does not make reading everything faster on this machine; it caps the load (200 processes at once down to 6), which is what froze machines before. The gain that matters for editing is reading one folder (about 0.2 to 0.9 s) instead of all of them (6 to 25 s). Both fetch runs use the new fetch plan, so there is no "before" number for fetching, and the fetch differences are within the noise of the overlapping runs.

### Regression Testing
All earlier tests, including the setup, sync, sparse, link and store suites, pass unchanged in the full run.

### Throwaway Obsidian
Checked with three folders, one with an uncommitted file: the folder list and switcher put the changed folder first with its state; the "…" menu shows **Archive…**; the dialog disables removal for the changed folder and lists why; removing a clean folder left only its note, copied it to the backup folder, and left the vault repository's status unchanged; the **Archived (1)** section survived disabling and enabling the plugin; **Restore** cloned it back as an independent folder; keeping files and restoring a kept folder worked.

## Manual Verification
1. Archive and restore a project whose remote is on GitHub or a Forgejo server (the throwaway check used a folder on disk, so link rendering was checked only in tests).
2. Open the note of a removed project and confirm its remote, branch, commit and pull-request links open the right pages, and that text you add outside the marked lines survives adding a server in settings.
3. With your real set of folders, watch how the folder list and **Switch folder…** feel at 50 or more folders.

## Follow-ups
- A submodule or subtree cannot have its files removed; that needs the existing teardown.
- Ignored files are in the backup copy only; a restore does not bring them back.
- A fuller overview page (search, groups, bulk actions with progress) is not part of this change.
- The Sync result's file count still includes files outside a partial folder's included paths (from the earlier work).
