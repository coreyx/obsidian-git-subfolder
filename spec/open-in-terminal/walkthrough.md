# Walkthrough: Open the folder in a terminal

"Open in terminal" in the "…" menu, below "Show folder in system explorer", opens a terminal in the managed folder.

## What Was Implemented
- **`src/core/terminal.ts`**: `terminalCommand` chooses the program as data (Windows Terminal or PowerShell, macOS Terminal, the first Linux terminal found, or the user's own with no arguments) and `onPath` looks a program up on the PATH. The folder is never in the arguments.
- **`src/ui/actions.ts`**: `openTerminal` starts only that program, detached, with no shell and the folder as the working directory; a missing program is reported in a notice.
- **`src/settings.ts`, `src/ui/settingsTab.ts`**: the "Terminal program" setting (empty means automatic).
- **`src/ui/view.ts`, `README.md`, `CHANGELOG.md`**: the menu item and docs.

## Verification & Test Results
- Full suite, `tsc` and lint: **Passed** (412 tests), including each platform's choice, the custom program, nothing installed, and the PATH lookup.
- In Obsidian (separate instance, Windows): the item is below "Show folder in system explorer" and the default launch raised no error: **Passed**. A program that does not exist shows "Could not start ...": **Passed**.

## Manual Verification
1. Press "Open in terminal" and check the terminal opens in the folder (`cd` or `pwd`). Only Windows was exercised here; macOS and Linux were tested only through the program-choice unit tests.
2. Set your own program under "Terminal program" and check it opens in the folder.

## Follow-ups
None.
