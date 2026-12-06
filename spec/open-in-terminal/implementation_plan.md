---
status: approved
---

# Open the folder in a terminal

Adds **Open in terminal** to the "…" menu, directly below "Show folder in system explorer". It opens a terminal window whose working directory is the managed folder, so you can run Git or other tools there.

## User Review Required

> [!IMPORTANT]
> This starts a program on your computer. The plugin runs only a terminal program (never a command you typed or text from a repository), with the folder as its working directory, and with no shell and no arguments taken from file names. The folder path is passed as a separate argument, never joined into a command line.

> [!NOTE]
> Which terminal opens is a setting, "Terminal", with a default per system: Windows Terminal (`wt`) if it is installed, otherwise Windows PowerShell; macOS Terminal; on Linux the first of `x-terminal-emulator`, `gnome-terminal`, `konsole`, `xterm` that exists. A custom program can be set, and it is started with the folder as its working directory only (no arguments).

## Open Questions

1. Is a single "Terminal program" setting (empty = automatic) enough, or do you want a list to choose from (Windows Terminal, PowerShell, Command Prompt, Git Bash)? The plan assumes the single setting.

## Proposed Changes

### Core

#### [NEW] `src/core/terminal.ts`
- [x] **TASK-1:** `terminalCommand(platform, custom, exists)` returns the program and arguments to start for a platform, as data: the custom program (no arguments) if set, else the platform default described above, else `undefined` when none is found. Unit tests in `tests/terminal.test.ts` cover each platform, the custom setting, nothing installed, and that the folder is never part of an argument string.

### View and settings

#### [MODIFY] `src/ui/actions.ts`, `src/ui/view.ts`, `src/settings.ts`, `src/ui/settingsTab.ts`
- [x] **TASK-2:** Add `Actions.openTerminal(snap)`: check the folder with `folderAbsPath`, start the terminal detached with `spawn` (no shell, `cwd` set to the folder, errors reported in a notice, no waiting). Add the "Open in terminal" menu item (icon `terminal`) below "Show folder in system explorer", and a "Terminal program" text setting (empty means automatic).

#### [MODIFY] `README.md`, `CHANGELOG.md`
- [x] **TASK-3:** Document the menu item and the setting; add a CHANGELOG entry under Unreleased.

## Verification Plan

### Automated Tests
`tests/terminal.test.ts` and the full suite, `tsc` and lint.

### Manual Verification
1. Open the "…" menu: "Open in terminal" sits below "Show folder in system explorer" and opens a terminal in that folder (`pwd` or `cd` shows it).
2. Set a nonexistent program in settings: a notice says it could not be started and nothing else happens.
