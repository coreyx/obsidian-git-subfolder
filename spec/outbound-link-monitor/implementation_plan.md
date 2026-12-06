---
status: approved
---

# Warn about links that leave a shared folder

An optional monitor that warns when a note inside a managed folder links to something outside that folder. Anyone else who gets the repository (a teammate, an agent, a second machine) will not have the outside file, so the link breaks for them. Off by default.

## User Review Required

> [!NOTE]
> The monitor only reads. It never edits a note, and it only looks at notes inside folders this plugin manages.

> [!NOTE]
> What counts as "leaving the folder": a link or embed (wikilink or Markdown link, any link format) whose target resolves to a file outside the managed folder, including images and other attachments. Links to files inside the folder, links to web addresses, and links that do not resolve at all are not reported by this monitor (an unresolved link is a different problem).

## Open Questions

1. Should the warning show as a short notice when you edit (once per note until the links change), or only in the view as a list, or both? The plan assumes **both**: a quiet notice, and a list in the view.
2. Should the folder note be exempt, since it often links to parent notes? The plan assumes **no exemption**, but a per-folder "ignore this folder" is included.

## Proposed Changes

### Core

#### [NEW] `src/core/outbound.ts`
- [x] **TASK-1:** `findOutbound(refs, folderPath)` takes the links of a note (from the same link data the link report uses) and returns those whose resolved target is outside the folder, with the note, the link text and the outside path. A note is only checked if it is inside the folder. Tests in `tests/outbound.test.ts` cover wikilinks and Markdown links, embeds, attachments, links inside the folder, web addresses, unresolved links, a folder whose name is a prefix of another (`Agent` and `Agent2`), and a subtree.

### Interface

#### [MODIFY] `src/ui/links.ts`, `src/ui/view.ts`, `src/settings.ts`, `src/ui/settingsTab.ts`, `src/main.ts`
- [ ] **TASK-2:** A setting "Warn about links that leave a managed folder" (off by default) and a per-folder "ignore" list. When on, the monitor listens to Obsidian's metadata `changed` event for notes inside a managed folder, waits briefly after the last change, and finds outbound links with `findOutbound`. It shows one notice per note, only when the set of outbound links changes, and never while the setting is off. All listeners are removed when the setting is turned off or the plugin unloads.
- [ ] **TASK-3:** An "Outbound links" section in the view for the selected folder (only when the setting is on and there is something to show): a list by note, each entry opening the note at the link, with a "Don't warn for this folder" action. Wording explains why in plain terms ("Others who get this repository will not have this file.").

#### [MODIFY] `README.md`, `CHANGELOG.md`
- [ ] **TASK-4:** Document the setting and what it does and does not check; CHANGELOG entry.

## Verification Plan

### Automated Tests
`tests/outbound.test.ts` and the full suite, `tsc` and lint.

### Manual Verification (in a throwaway Obsidian, run by me, with wikilinks on and off)
1. With the setting off: editing a note with an outside link shows nothing.
2. On: a note with an outside link raises one notice and appears in the view; fixing the link clears it.
3. A link to a note inside the folder, a web link and an unresolved link raise nothing.
4. "Don't warn for this folder" stops the notices and the list for that folder.
