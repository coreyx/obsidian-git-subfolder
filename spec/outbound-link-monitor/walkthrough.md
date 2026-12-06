# Walkthrough: Outbound link monitor

An optional, off-by-default, read-only warning for notes in a managed folder that link to files outside it, which would break for anyone else who gets the repository.

## What Was Implemented
- **`src/core/outbound.ts`**: `findOutbound` (links whose resolved target is outside the folder, from notes inside it; web and unresolved links ignored; `Agent` vs `Agent2` handled), `isInside`, and `outboundKey` so a notice repeats only when the set changes.
- **`src/ui/outbound.ts`**: `OutboundMonitor` listens to the metadata cache's `changed` event, waits for quiet per note, and shows one notice when the note's set of outside links changes. It does nothing while the setting is off, and can silence a folder.
- **`src/ui/view.ts`**: a "Links that leave this folder" card with each link opening its note, and "Don't warn for this folder".
- **`src/settings.ts`, `src/ui/settingsTab.ts`, `src/main.ts`**: `warnOutboundLinks` (off) and a per-folder `ignoreOutbound`; the listener is registered through Obsidian so it is removed on unload, and the handler returns immediately when the setting is off.
- **`README.md`, `CHANGELOG.md`**: documented.

## Verification & Test Results
- Full suite, `tsc` and lint: **Passed** (453 tests), including `tests/outbound.test.ts` (wikilinks, Markdown links, embeds, attachments, inside links, web and unresolved links, folder-name prefix, nested folder) and settings normalization.
- Throwaway Obsidian 1.13.7 (wikilinks on, shortest format): setting off shows nothing: **Passed**. On: one notice and a card listing the note and the attachment, with the inside link, web link and unresolved link left out: **Passed**. Same set again: no second notice: **Passed**. Set changes: a new notice: **Passed**. Fixing the link clears the card: **Passed**. "Don't warn for this folder" removes the card and stops notices: **Passed**.

## Manual Verification
1. Repeat with Markdown links and the relative and absolute formats.
2. Edit a note in a subtree folder and confirm the same behavior.

## Follow-ups
- The monitor reads links on edit and when the view redraws, not for notes never opened since Obsidian started beyond what its cache holds. Frontmatter links are included only if the cache lists them.
