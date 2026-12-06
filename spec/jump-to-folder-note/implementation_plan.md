---
status: approved
---

# Jump to the folder's note, or create it

Adds an icon button next to the folder picker in the Git Subfolder view. When the folder has a folder note, it opens and focuses that note. When it has none, the same button offers to create one.

## User Review Required

> [!IMPORTANT]
> Creating a folder note adds a new, empty file to the managed folder, which is the folder's own Git repository. It then shows in the Changes list as a new file until you commit it. The plugin only ever creates the note when you press the button, and never overwrites or changes an existing note.

> [!NOTE]
> A folder note is a note inside the folder with the same name as the folder (`Agent/Agent.md`), the convention Notebook Navigator uses. Only that convention is recognised. It is a plain vault lookup, so it does not depend on any plugin.

## Open Questions

None at this time.

## Proposed Changes

### Core

#### [MODIFY] `src/core/openTargets.ts`
- [x] **TASK-1:** Add `folderNotePath(folderPath)` returning the vault path of the folder's note (`<folder>/<name>.md`, where `<name>` is the folder's last path segment). Unit tests in `tests/openTargets.test.ts` cover nested and top-level folders, names with spaces and non-ASCII characters, and a trailing slash.

### View

#### [MODIFY] `src/ui/actions.ts`, `src/ui/view.ts`, `styles.css`
- [x] **TASK-2:** Add `Actions.folderNote(snap)` (the existing file, if any), `Actions.openFolderNote(snap)` (opens it, reusing an open tab for it, and focuses it) and `Actions.createFolderNote(snap)` (creates the empty note only if it does not exist, shows a notice if creating fails, then opens it). In the header, next to the folder picker, add an icon button: `folder-symlink` with the accessible name "Open the folder note for <folder>" when the note exists, and `file-plus` with "Create a folder note for <folder>" when it does not. The button redraws when notes are created or deleted, so it always matches.

#### [MODIFY] `README.md`, `CHANGELOG.md`
- [x] **TASK-3:** Document the button, the convention it recognises, and that creating a note adds an uncommitted file; add a CHANGELOG entry under Unreleased.

## Verification Plan

### Automated Tests
`tests/openTargets.test.ts` and the full suite, `tsc` and lint.

### Manual Verification
1. A folder with `Agent/Agent.md`: the button opens that note.
2. A folder without it: the button offers to create one; pressing it creates `Agent/Agent.md`, opens it, switches the button to "Open", and the new file appears in the Changes list.
3. Pressing it again never overwrites the note.
