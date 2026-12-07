# Getting started

This walks you from install to your first sync. It assumes Obsidian on a desktop computer and [Git](https://git-scm.com/) installed.

## 1. Install

1. Install the **BRAT** community plugin and enable it.
2. In BRAT, choose **Add Beta plugin** and enter `coreyx/obsidian-git-subfolder`. If the repository is private, BRAT needs a GitHub personal access token with read access to it.
3. Enable **Git Subfolder** in *Settings > Community plugins*.

The plugin needs Obsidian 1.11.4 or later and runs the `git` already on your computer. If Git is not found, set its path under *Settings > Git Subfolder > Git executable*.

## 2. Pick a mode

If you are not sure, choose **Independent**. It keeps the folder's history completely separate from your vault's own backups. The README's [three modes](../README.md#the-three-modes) table explains the others.

## 3. Add a folder

Open the Git Subfolder view (the ribbon button, or *Open Git Subfolder* in the command palette) and start the setup wizard. It asks one question at a time: the folder, your goal, where the repository comes from (a new one, one already in the folder, or a remote address to clone), and the details. Before anything runs, it shows every command and file change, so you can read it first.

If your vault already has submodules, they are found when the plugin loads and you can add them with one click.

## 4. Work in the view

- **Changes** lists what you changed. The note button beside a Markdown file opens that note. Stage, commit and discard from the list.
- **Incoming** shows the remote's new commits and the files they change, with diffs, before you pull anything.
- **Sync** fetches, pulls and pushes in one press. A pull that ends in conflicts stops before anything is pushed.
- The **…** menu has *Show folder in system explorer* and *Open in terminal*. The button beside the folder picker opens the folder's note.

## Including only part of a repository

If you only want some of a repository, such as `docs/` from a code repository, tick **Include only part of the repository** on the wizard's details step (Independent folders cloned from a remote address).

- List the folders and files to include, one per line: `docs`, `README.md`, `CHANGELOG.md`, `RELEASE_NOTES.md`. Anything not listed is never written to your vault.
- Files keep their place, so `docs/a.md` appears at `<folder>/docs/a.md`.
- *Also include the SpecDevShip folders* adds `spec`, `analysis`, `investigations` and `pre-production`, including ones the repository only gets later. Untick it to leave them out.
- *Skip downloading the contents of other files* saves time and space on a big repository. If the server cannot do it, a normal download is used.
- Later, use **Change included folders…** in the "…" menu. It refuses to hide a folder that has uncommitted changes, so nothing disappears from view.
- A repository you already set up with Git's sparse checkout is recognized automatically.

## Working with many folders

- **Switch folder…** in the command palette searches your folders by name and shows each one's state. Folders with a problem, changes to commit or push come first, then those with new remote commits.
- Under *Settings > Git Subfolder > Syncing*, **Parallel Git commands** limits how many Git commands run at once. The default (6) suits most machines.
- To put a project away, use **Archive…** in the "…" menu. Choose **Keep the files here** to stop managing the folder, or **Remove from the vault** to copy it to the backup folder, delete it and leave a note with its remote links. Removal is offered only when nothing would be lost; the dialog lists what to fix first.
- Archived projects are under **Archived** in the view. **Restore** puts a kept folder back in the list, or clones a removed one again to the same place. The command **Restore archived project…** does the same from the palette.
- The note's generated section sits between two comment lines. Write anything you like outside them; the plugin only rewrites what is between them.

## 5. Optional extras

Turn these on under *Settings > Git Subfolder* when you want them: checking remotes every few minutes, a notice when the remote has new commits, automatic pulls when it is safe, open pull requests, and the link checks described in [Links and sharing](links.md). The full list is in the [settings reference](settings.md).

## If something goes wrong

See [Troubleshooting](troubleshooting.md), or use *Copy diagnostics* in settings. It copies versions, modes and vault-relative paths, with no absolute paths, credentials or note names, which makes it safe to paste into an issue.
