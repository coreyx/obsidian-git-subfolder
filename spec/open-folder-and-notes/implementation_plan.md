---
status: approved
---

# Show the folder in the system file explorer, and open changed notes

Two shortcuts in the Git Subfolder view: a "Show folder in system explorer" item in the "…" menu, and an "Open note" button on each changed Markdown file in the Changes list that opens that note in Obsidian.

## User Review Required

> [!NOTE]
> "Show folder" opens the managed folder's own directory in Explorer, Finder or the file manager. It uses Electron's `shell.openPath`, so it is desktop-only (the plugin already is). It never opens a path outside the vault.

> [!NOTE]
> "Open note" appears only for `.md` files that still exist (not deleted ones) and are inside the vault. Other files keep only the diff and discard buttons. For a subtree folder, the change paths are relative to the vault repository, and the plan maps them to vault paths the same way the rest of the view does.

## Open Questions

None at this time.

## Proposed Changes

### Core

#### [NEW] `src/core/openTargets.ts`
- [x] **TASK-1:** Add `folderAbsPath(vaultAbs, folderPath)` (joins and refuses anything that escapes the vault) and `noteVaultPath(snap, change)` returning the vault-relative path of a changed file, or `undefined` unless it is a Markdown file that is not deleted and is inside the folder. Cover with unit tests in `tests/openTargets.test.ts`, including independent, submodule and subtree path mapping, deleted and renamed files, non-Markdown files and `..` paths.

### View

#### [MODIFY] `src/ui/view.ts`, `src/ui/actions.ts`
- [ ] **TASK-2:** Add a "Show folder in system explorer" item (icon `folder-open`) to the "…" menu, shown whenever a folder is selected. It calls Electron's `shell.openPath` on `folderAbsPath(...)` and shows a Notice with the reason if the folder is missing or the call returns an error.
- [ ] **TASK-3:** Add an "Open note" icon button (`file-text`, accessible name "Open note <path>") to each change row for which `noteVaultPath` returns a path. It opens the note in a tab through the workspace and shows a Notice if the file is not in the vault index.

#### [MODIFY] `styles.css`, `README.md`, `CHANGELOG.md`
- [ ] **TASK-4:** Keep the row from overflowing in a narrow pane with the extra button. Document both shortcuts in the README, and add them under Unreleased in the CHANGELOG.

## Verification Plan

### Automated Tests
`tests/openTargets.test.ts` (Vitest, in the project's existing suite) checks the path helpers listed in TASK-1, and the full suite, `tsc` and lint must pass.

### Manual Verification
1. In a scratch Obsidian, open the "…" menu: "Show folder in system explorer" is present and opens the folder's directory.
2. Change a note and a non-Markdown file: only the note's row has "Open note", and clicking it opens that note.
3. Delete a note: its row has no "Open note" button.
4. Narrow the pane to about 300 px: nothing overflows.
