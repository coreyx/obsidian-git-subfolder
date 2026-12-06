# Links and sharing

Two optional features look after the links in your notes. Both only read unless you press a button to fix something.

## Why links break after a pull

Obsidian updates links when you move or rename a note inside the app. When Git moves a file during a pull, nothing in Obsidian knows, so links can:

- stop working (a link by path to the old location),
- quietly point at a different note, when another note elsewhere has the same name,
- point at a file the pull deleted.

Links written as short wikilinks (`[[Name]]`) usually survive a move, so the damage mostly shows up in links that include a path.

## Checking after a pull

With *Check links after a pull moves files* on (the default), the plugin remembers your links before each pull and compares them afterwards, using the renames Git itself reports. If something needs attention, a **Links need attention** card appears:

- counts of links that no longer work, that now point somewhere else, and that point at a removed file,
- a list where each entry opens its note at the link,
- a list of Canvas files that mention a moved file. These are only listed, never edited.

A very large pull (over two thousand moved files) is not checked and says so. Dismiss the card with its close button.

## Fixing links

If a new location is known from a Git rename, **Fix links…** opens a preview: each note, the old link, the new link, and a checkbox. Untick any you want to leave, then press **Apply**.

- A fixed link keeps its style: wikilink or Markdown link, its shown text, its heading, and whether it is an embed.
- The new link text follows your vault's own link settings (wikilinks or Markdown, shortest, relative or absolute path).
- A link is only changed if its text is still where it was found; otherwise it is skipped and counted.
- The button only appears while Obsidian's *Settings > Files and links > Automatically update internal links* is on. Turn that off and the plugin never edits your links.
- By default only notes outside the managed folder are fixed. The folder's own notes belong to the remote repository, so changing them leaves uncommitted changes; turn on *Fix links in the folder too* if you want that.
- *Fix links automatically after a pull* skips the preview. It is off by default.
- **Undo last link fix** puts the last repair back, link by link, but only where the note still has the fixed text.

Links to a file that was moved *and* heavily edited may not be reported as a rename by Git. They are listed as removed and not repaired.

## Warning about links that leave a shared folder

If you share a managed folder, with an AI agent, a teammate or another machine, any link from a note inside it to a file outside it will break for them. Turn on **Warn about links that leave a managed folder**:

- editing such a note shows one notice, and again only if its set of outside links changes,
- the view lists them under **Links that leave this folder**, each opening its note at the link,
- **Don't warn for this folder** silences one folder.

Links to files inside the folder, web addresses and links that do not resolve are not reported.
