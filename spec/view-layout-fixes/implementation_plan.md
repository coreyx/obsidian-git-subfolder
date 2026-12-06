---
status: draft
---

# View layout fixes

Three small layout bugs in the Git Subfolder view, found by use. This plan was written after the fixes were made, and the fixes are not released yet; see "User Review Required".

## User Review Required

> [!IMPORTANT]
> The fixes were made without a plan or approval, and they carry no checklist trailers in their first commits. Those local commits are being rewritten before they are pushed. Nothing here has been seen in Obsidian.

## Open Questions

None at this time.

## Proposed Changes

### Interface

#### [MODIFY] `src/ui/view.ts`
- [x] **TASK-1:** Open the "Switch branch…" list at the position where the "…" menu was opened, instead of a fixed spot at the centre of the window.
- [x] **TASK-2:** Remove the leading spaces from the branch, tracking and ahead/behind pieces of the branch line, because a flex row drops them and the text ran together.

#### [MODIFY] `styles.css`
- [x] **TASK-3:** Space the branch line with a gap. Let the changes row and diff block shrink to the pane's width (`min-width: 0`, `max-width: 100%`), and make diff lines wrap (`pre-wrap`, `overflow-wrap: anywhere`) so long lines no longer run off the view.

## Verification Plan

### Automated Tests
The Vitest suite, type check and lint must still pass. The suite does not test layout.

### Manual Verification
1. Open the "…" menu and choose "Switch branch…". Confirm the list opens next to the button.
2. Confirm the branch line reads as separate pieces: branch, tracking remote, ahead and behind.
3. Open the diff of a file with very long lines in a narrow sidebar. Confirm lines wrap and nothing scrolls sideways or runs outside the pane.

## Visual design application

No design system or art bible exists for this product, so there was nothing to apply. These are corrections to spacing and wrapping, not a new look.
