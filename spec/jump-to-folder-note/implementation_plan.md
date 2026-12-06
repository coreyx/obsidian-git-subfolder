---
status: draft
---

# Jump to the folder's note

Adds an icon button next to the folder picker in the Git Subfolder view that opens the folder's own note (its "folder note") in Obsidian. When the folder has no folder note, the button is shown disabled, with a tooltip saying why, so the layout does not jump around.

## User Review Required

> [!NOTE]
> The button only opens an existing note. It never creates one, because that would add a file to the folder's Git repository.

> [!NOTE]
> A folder note is found by the two common conventions, checked in this order: a note named like the folder inside it (`Agent/Agent.md`), then a note named like the folder next to it (`Agent.md` beside the `Agent` folder). The first one that exists is used. Both are plain vault lookups, so it works with the built-in file explorer or any folder-navigation plugin, and does not depend on one.

## Open Questions

1. Which folder-note convention does your setup use? If it is something else (for example `index.md`, or a name set in a plugin), say so and I will add it.
2. Instead of disabling the button when there is no folder note, would you prefer it to offer **Create folder note**? I left it out because it changes the repository, but it is a small addition if you want it.

## Proposed Changes

### Core

#### [MODIFY] `src/core/openTargets.ts`
- [ ] **TASK-1:** Add `folderNoteCandidates(folderPath)` returning the vault paths to try, in order (`<folder>/<name>.md`, then `<parent>/<name>.md`, handling a folder at the vault root). Unit tests in `tests/openTargets.test.ts` cover nested and top-level folders, names with spaces and non-ASCII characters, and a folder path with a trailing slash.

### View

#### [MODIFY] `src/ui/view.ts`, `src/ui/actions.ts`, `styles.css`
- [ ] **TASK-2:** Add `Actions.folderNote(snap)` that returns the first existing candidate as a file, and `Actions.openFolderNote(snap)` that opens it in a tab (reusing an open tab for it if there is one) and focuses it. In the header, add an icon button (`folder-symlink`, accessible name "Open the folder note for <folder>") next to the folder picker. It is enabled only when a folder note exists; otherwise it is disabled, with the tooltip "This folder has no folder note." Redraw when notes are created or removed so the button stays correct.

#### [MODIFY] `README.md`, `CHANGELOG.md`
- [ ] **TASK-3:** Document the button and which conventions it recognises; add a CHANGELOG entry under Unreleased.

## Verification Plan

### Automated Tests
`tests/openTargets.test.ts` and the full suite, `tsc` and lint.

### Manual Verification
1. A folder with `Agent/Agent.md`: the button is enabled and opens that note.
2. A folder with only `Agent.md` beside it: the button opens that note.
3. A folder with neither: the button is disabled, with its tooltip. Create the note: the button becomes enabled without reopening the view.
