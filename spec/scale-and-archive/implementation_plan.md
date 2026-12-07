---
status: approved
---

# Run about 50 active folders comfortably, and archive the rest behind a note

Today every refresh reads every folder at once, which does not hold up past a few dozen folders. This plan caps the work the plugin does at any moment so about 50 active folders stay responsive, and adds archiving for projects that are not in active development: an archived folder stops costing anything, and a note in its place points to its remote resources.

## User Review Required

> [!IMPORTANT]
> **Archiving can remove a folder from the vault.** "Remove from vault" copies the folder to the backup folder, then deletes it from the vault, and only after checks pass: nothing uncommitted, nothing unpushed, and the remote still reachable. "Restore" clones it again from the remote. Anything that exists only locally (ignored files, untracked files) is in the backup copy, not in the clone.

> [!IMPORTANT]
> **Assumptions to confirm** (reply with any you want changed):
> 1. **Removal is for independent folders only in this release.** Submodules and subtrees have entries in the vault repository (`.gitmodules`, a gitlink, merged history), so removing them belongs to the existing teardown. For those, archiving offers "Keep files, stop managing" only.
> 2. **The stub note exists only after "Remove from vault".** It is `<Folder>/<Folder>.md`, the same path as the folder note, so existing `[[links]]` to the folder note keep working. When files are kept, the existing folder note is left alone.
> 3. **The plugin owns only a marked section of the stub note.** Text you write outside the markers is kept when the section is refreshed.
> 4. **An active-folder limit is not enforced.** About 50 is the design target; the plugin only makes more folders slower, never refuses them.
> 5. **The quick switcher and state markers are small additions**, not a full overview page. A fuller overview can be its own spec.

> [!NOTE]
> The stub note and the archive record contain only the remote's web address (credentials removed), branch, last commit and dates. No local paths.

## Open Questions

None at this time beyond the assumptions above.

## Proposed Changes

### Performance (the first half of this release)

#### [MODIFY] `src/git/runner.ts`
- [x] **TASK-1:** Add a global limit on running Git processes (default 6, setting "Parallel Git commands", range 1–16). Commands wait their turn in order; cancel and timeout still work while waiting. The per-repository queue is unchanged.

#### [MODIFY] `src/main.ts`, `src/core/store.ts`
- [x] **TASK-2:** Refresh only the folder that changed. A create, modify, delete or rename event refreshes `registry.containing(path)`, debounced per folder, instead of every folder.
- [x] **TASK-3:** The slow timer refreshes folders one batch at a time, the least recently read first, skipping any read within the last interval, instead of all at once.
- [x] **TASK-4:** Auto-fetch runs three folders at a time, at most two per server, starts each after a small random delay, does not start a round while the previous one is still running, and fetches the least recently fetched first. A round's notifications and safe auto-pulls are unchanged.

#### [NEW] `src/ui/switcher.ts` and [MODIFY] `src/ui/view.ts`
- [ ] **TASK-5:** A "Switch folder…" command (fuzzy search over folder paths, each row showing its state and counts) and a state marker on each entry of the folder dropdown, with folders that need attention first.

#### [NEW] `tests/scale.test.ts`
- [ ] **TASK-6:** A benchmark, run only with `BENCH=1`, that creates 50 and 200 real repositories and records refresh time, fetch-round time and the most Git processes running at once, before and after. Normal test runs include a smaller test that proves the limit holds (never more than the limit at once) and that an edit refreshes one folder.

### Archive (the second half)

#### [NEW] `src/core/archiveProject.ts`
- [ ] **TASK-7:** `ArchivedProject` records in settings (`archived: []`): id, vault path, mode, redacted remote address, branch, last commit, included paths for a partial folder, archived date, and whether the files were removed. `archivePreflight` refuses removal for anything but an independent folder, and when there are uncommitted changes, unpushed commits, a conflict or an unreachable remote, naming what to fix.
- [ ] **TASK-8:** `archiveProject`: stop managing the folder; for "Remove from vault", copy it to the backup folder with the existing archive helper, delete it, and write the stub note. `restoreProject` re-adds a kept folder, or clones a removed one again to the same path (honouring the included paths) and replaces the stub note with the folder note.

#### [NEW] `src/core/archiveNote.ts`
- [ ] **TASK-9:** `renderArchiveNote` builds the marked section: the remote and branch as links, the last commit, a link to open pull requests where the host has them, the archive date and how to restore. `applyArchiveNote(existing, section)` replaces only the marked section and leaves the rest of the note as written.

#### [MODIFY] `src/ui/view.ts`, `src/ui/actions.ts`, `src/main.ts`
- [ ] **TASK-10:** "Archive…" in the "…" menu opens a dialog that asks keep-or-remove (remove only when allowed, with the preflight problems shown), then confirms. An "Archived (N)" section lists archived projects with their remote links and "Restore". Archived folders are skipped by refresh, fetch, Sync all, the link monitors and the status bar. A "Restore archived project…" command is added.
- [ ] **TASK-11:** Archived records and stub notes survive a restart; a stub note is refreshed when the remote's address changes in settings or on restore; diagnostics counts archived projects.

#### [MODIFY] `README.md`, `docs/`, `CHANGELOG.md`
- [ ] **TASK-12:** Document the 50-folder target, the parallel-commands setting, archiving, restoring and the stub note; add the walkthrough.

## Verification Plan

### Automated Tests
Vitest with real temporary repositories, as in the rest of the suite:
1. The runner never runs more than the limit at once, waits in order, and a cancelled waiting command never starts.
2. An edit in one folder refreshes that folder only; the timer refresh skips recently read folders.
3. Auto-fetch caps parallelism per round and per server, and a second round does not start while one runs.
4. Preflight refuses each unsafe case with a message naming the cause; removal copies to the backup folder before deleting; restore re-clones and keeps the included paths of a partial folder.
5. The note section is replaced without touching text around it, contains no local path or credential, and archived folders cost no Git commands.
6. The benchmark (`BENCH=1`) gives before and after numbers for 50 and 200 folders.

### Manual Verification
Checked in a throwaway Obsidian, then listed in the walkthrough: archive with removal and with keeping files; restore both; the stub note's links; the quick switcher with 50 folders; Sync all and auto-fetch while archived folders are left alone. Left to you: archive and restore against a real GitHub or Forgejo remote.
