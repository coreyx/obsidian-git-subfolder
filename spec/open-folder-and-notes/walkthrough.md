# Walkthrough: Show the folder and open changed notes

The "…" menu has **Show folder in system explorer**, and each changed Markdown file in the Changes list has an **Open note** button that opens the note in Obsidian.

## What Was Implemented

### 1. Paths
- **`src/core/openTargets.ts`**: `folderAbsPath` (refuses anything outside the vault) and `noteVaultPath` (the vault path of a changed Markdown file that still exists and is inside the folder; maps subtree paths, which start at the repository root, back to the vault). Tests in `tests/openTargets.test.ts`.

### 2. View
- **`src/ui/actions.ts`, `src/electron.d.ts`**: `showFolder` uses Electron's `shell.openPath` and reports a failure in a notice; `openNote` opens the file in a new tab.
- **`src/ui/view.ts`**: the menu item, and the note button on each eligible change row.
- **`README.md`, `CHANGELOG.md`**: documented.

## Verification & Test Results

### Automated Tests
Full suite (405 tests): **Passed**; `tsc` and lint clean.

### In Obsidian (separate instance, scratch vault)
- The "…" menu lists "Show folder in system explorer": **Passed**. Calling it opened the folder with no error notice.
- Of a modified note, a deleted note, a modified image and a new note, only the two existing notes have the button: **Passed**.
- Pressing the button opened that note: **Passed**.
- A 300 px wide pane has no overflow with the extra button: **Passed**.

## Manual Verification
Confirm that the folder that opens in your system's file manager is the right one on your platform (checked on Windows only).

## Follow-ups
None.
