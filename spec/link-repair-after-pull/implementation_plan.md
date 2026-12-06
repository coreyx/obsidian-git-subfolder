---
status: approved
---

# Find and fix links that a pull breaks

A pull can move or rename notes outside Obsidian's sight, so Obsidian does not update links to them or from them. This adds (1) a read-only report after a sync of links that broke or now point at a different note, and (2) an opt-in repair that rewrites them, for both wikilinks and Markdown links, in any link format.

## User Review Required

> [!IMPORTANT]
> The repair (tasks 6 to 8) edits notes. By default it touches only notes **outside** the managed folder (the vault's own notes), which belong to the vault's backup. Editing notes **inside** the managed folder is a separate setting, because the edits become uncommitted local changes. Nothing is edited without a preview, and the last repair can be undone.

> [!IMPORTANT]
> Automatic repair is a setting that is off by default, and it only runs when Obsidian's own "Automatically update internal links" is on. If that is off, the plugin reports but never edits.

> [!NOTE]
> Measured in Obsidian 1.13.7 with files moved outside the app: no rename event is raised (only a create and a delete), links in other notes are not rewritten, and `[[Name]]` or `[Name](Name.md)` can **silently start pointing at a different note** with the same name elsewhere in the vault. That case, not only plain breakage, is what the report must catch. The same test showed that links in code spans are not in Obsidian's link cache (so they are left alone), and that `generateMarkdownLink` produces the right text for wikilinks and Markdown links in the shortest, relative and absolute formats.

> [!NOTE]
> Renames are read from Git (`diff -M` between the commit before and after the sync), not guessed from file events. Git treats a heavily edited moved file as a delete plus an add, so only renames Git reports are repaired. Everything else is listed in the report for you to handle.

## Open Questions

None at this time. Tasks 1 to 5 (the report) can be approved and built before tasks 6 to 8 (the repair); say if you want the repair split into its own spec.

## Proposed Changes

### Core (no Obsidian imports, unit-tested)

#### [NEW] `src/core/renames.ts`
- [/] **TASK-1:** `parseNameStatus(output)` parses `git diff -M --name-status -z` into renames (old path, new path, similarity), deletions and additions, handling spaces, non-ASCII names and a folder move reported as many renames. `toVaultPath(repoPath, ctx)` maps a repository path to a vault path for a folder with its own repository and for a subtree (repository root offset), refusing anything outside the folder. Tests in `tests/renames.test.ts`.
- [ ] **TASK-2:** `NestedRepo.renamedBetween(before, after)` runs the diff read-only, and the store remembers the commit before each sync so the range is known afterwards. Tests with real temporary repositories: a move, a rename in place, a move with an edit, a folder move, a case-only rename.

#### [NEW] `src/core/linkReport.ts`
- [ ] **TASK-3:** Pure functions over plain data: `diffLinks(before, after, moves)` takes the links of each note before the sync (source, original text, link text, and the file it resolved to) and after it, and returns three lists: links that **broke**, links that **now resolve to a different file** than before, and **embedded or linked files that disappeared with no rename**. `planRewrites(report, moves, makeLink)` decides, for links that broke or retargeted because of a Git-reported rename, the replacement text (from an injected `makeLink`), and leaves ambiguous cases alone. Tests cover wikilinks and Markdown links, `#heading`, `|alias`, embeds, spaces and percent-encoding, links in the moved note itself (outgoing), a silent retarget to a same-named note, and an unresolvable case.

### Obsidian side

#### [NEW] `src/ui/links.ts`, [MODIFY] `src/ui/actions.ts`, `src/ui/view.ts`
- [ ] **TASK-4:** Before a sync, snapshot link data from Obsidian's metadata cache (links, embeds and frontmatter links with positions, plus what each resolves to) for notes inside the folder and notes that link into it; after the sync, wait for the cache's `resolved` event (with a time limit), re-read, and build the report with `diffLinks`. Also list `.canvas` files that contain a moved file's old path (listed only, never edited). Capped for very large pulls, with a summary line instead of a list.
- [ ] **TASK-5:** A "Links need attention" banner after a sync, only when something is found: counts for broken links and for links that now point at a different note, and a list where each entry opens its note at the link. A setting "Check links after a pull moves files" (on by default; the check is read-only). Copy diagnostics gets the counts only, never note names.
- [ ] **TASK-6:** "Fix links…" opens a preview of every change as old text to new text per note, with checkboxes. Applying edits each note with `vault.process`, checking that the original text is still at the recorded place and skipping any link that has changed. New text comes from `fileManager.generateMarkdownLink`, so it follows the vault's current wikilink/Markdown and shortest/relative/absolute settings. The settings "Fix links in the folder too" (off by default) and "Fix links automatically after a sync" (off by default; also needs Obsidian's own auto-update setting on) are added.
- [ ] **TASK-7:** Undo: the last repair's list (note, original text, new text) is kept in plugin data, with an "Undo last link fix" action that restores each link only if it still holds the new text. It stores link text only, not note contents.

#### [MODIFY] `README.md`, `CHANGELOG.md`
- [ ] **TASK-8:** Document the report, the repair, the settings and their defaults, the limits (Canvas files listed only; renames Git did not report are reported, not repaired), and the undo; CHANGELOG entry.

## Verification Plan

### Automated Tests
`tests/renames.test.ts`, `tests/linkReport.test.ts`, the store tests for the commit range, and the full suite, `tsc` and lint.

### Manual Verification (in a throwaway Obsidian, run by me)
Repeat with Markdown links on and off, and with relative, shortest and absolute formats:
1. Pull a commit that moves a note to another folder: the report lists the broken inbound and outgoing links; "Fix links" rewrites them and the links resolve.
2. Pull a commit that renames a note while another note elsewhere has the old name: the report flags links that now point at the other note.
3. A moved note linked from a Canvas file: the Canvas is listed, not edited.
4. Undo restores the original text; with Obsidian's auto-update setting off, nothing can be edited.
