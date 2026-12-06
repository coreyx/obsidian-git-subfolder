# Walkthrough: Jump to the folder's note

An icon button next to the folder picker opens the folder's note (a note inside the folder with the folder's own name), or creates it when there is none.

## What Was Implemented
- **`src/core/openTargets.ts`**: `folderNotePath`, with unit tests.
- **`src/ui/actions.ts`**: `folderNote`, `openFolderNote` (reuses the tab that already shows the note) and `createFolderNote` (never replaces an existing note; reports a failure in a notice).
- **`src/ui/view.ts`**: the button, "Open the folder note for <folder>" or "Create a folder note for <folder>", redrawn when the note is created, deleted or renamed.
- **`README.md`, `CHANGELOG.md`**: documented, including that a created note shows as a new, uncommitted file.

## Verification & Test Results
- Full suite, `tsc` and lint: **Passed** (412 tests).
- In Obsidian (separate instance, scratch vault): a folder with its note shows "Open" and opens it; a folder without shows "Create", creating makes an empty note, opens it, flips the button to "Open" and lists it under Changes as new; deleting the note flips it back: **Passed**.

## Manual Verification
With Notebook Navigator, confirm that a folder note you created appears there as the folder's note.

## Follow-ups
None.
