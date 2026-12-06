# Walkthrough: Link repair after a pull

When a pull moves or renames files, the plugin now compares the vault's links before and after, reports the ones that broke or quietly changed target, and can repair them after a preview, with undo.

## What Was Implemented

### 1. Reading what a pull moved
- **`src/core/renames.ts`**: parses `git diff -M --name-status -z` into renames, deletes and adds, and maps repository paths to vault paths (refusing `..` and paths outside the folder).
- **`src/core/repo.ts`, `src/core/subtree.ts`, `src/core/store.ts`**: `changesBetween` for independent/submodule and subtree folders, and `trackPull`, which remembers the commit before every pull and calls hooks before and after.

### 2. Finding broken links
- **`src/core/linkReport.ts`**: `diffLinks` pairs each link before and after and classifies it as broken, retargeted (now points at a different note) or removed; `planRewrites` turns those into text changes.
- **`src/ui/links.ts`**: `LinkWatcher` snapshots links from Obsidian's metadata cache before the pull, waits for the index to settle after it, re-reads, and lists Canvas files mentioning moved files (listed only, never edited). Very large pulls are summarized instead.

### 3. The report and settings
- **`src/ui/view.ts`**: a "Links need attention" card with counts and a list; each entry opens its note at the link.
- **`src/settings.ts`, `src/ui/settingsTab.ts`**: "Check links after a pull moves files" (on, read-only), "Fix links in the folder too" (off), "Fix links automatically after a pull" (off).
- **`src/core/diagnostics.ts`**: counts only, no note names.

### 4. Repair and undo
- **`src/core/linkText.ts`**: rewrites a link in its original style (wikilink or Markdown, alias, heading, embed); the path comes from Obsidian's `fileToLinktext`, so the vault's link format is followed.
- **`src/ui/linkFix.ts`, `src/ui/links.ts`**: a preview with a checkbox per change; `vault.process` applies each change only if the original text is still there. Editing happens only when Obsidian's "Automatically update internal links" is on.
- **`LinkFixRecord` in `src/settings.ts`**: the last repair (note path, old and new link text) is kept for "Undo last link fix", which restores a link only if the new text is still in place.
- **`README.md`, `CHANGELOG.md`**: documented.

## Verification & Test Results

### Automated Tests
Full suite, `tsc` and lint: **Passed** (446 tests), including rename parsing, link diffing and planning, link formatting, settings normalization of the saved repair, and diagnostics without note names.

### Regression Testing
All earlier suites were re-run as part of the full run: **Passed**.

### In a throwaway Obsidian 1.13.7 (Markdown links on, relative format, `alwaysUpdateLinks` on)
- Files moved, renamed and deleted by Git outside Obsidian: report listed broken, retargeted (same-named note elsewhere) and removed links, and the Canvas file: **Passed**. A link in a code span was ignored.
- Preview with one change unticked, then apply: only the ticked links changed, aliases, headings and encoding kept: **Passed**.
- Undo: note restored byte for byte, record cleared: **Passed**.
- Obsidian's link updating off: no Fix button, a message says why, nothing edited even with automatic repair on: **Passed**.
- Folder scope: its own notes excluded by default, included with the setting: **Passed**.
- Automatic repair on: the next pull repaired links without a prompt: **Passed**.

## Manual Verification
1. In a vault with "Use Wikilinks" on and "Shortest path" format, repeat: have a remote move a note, pull, check the card, run Fix links, then Undo.
2. Repeat with Markdown links and the absolute format.
3. Pull a rename where the file was also heavily edited; confirm it is reported as removed, not repaired.

## Follow-ups
- Shortest and absolute formats, and wikilinks off, were not run in the scratch vault (see Manual Verification).
- Renames Git does not detect are reported but not repaired.
- The outbound link monitor is a separate spec (`spec/outbound-link-monitor`).
