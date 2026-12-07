# Troubleshooting

## First step: copy diagnostics

*Settings > Git Subfolder > Copy diagnostics* copies versions, modes and vault-relative paths, plus counts from the link check. It leaves out absolute paths, credentials and note names, so it is safe to paste into an issue.

## Git is not found

Set *Git executable* to the full path of `git`. On Windows that is usually under `Program Files\Git\cmd`. The plugin runs the Git already installed and never bundles one.

## A folder shows changes that are not real

On Windows, files with different line endings can show as modified with "no textual changes". The plugin hides these. If a file keeps showing up, add a `.gitattributes` file in the folder's repository that fixes the line endings (for example `* text=auto eol=lf`), commit it, and refresh.

## Subtree pull says the vault repository is not clean

`git subtree pull` needs a completely clean vault repository. If your backup tool has uncommitted changes pending, the plugin lists the files and waits. Let the backup finish, or commit, and try again. Subtree push does not have this limit.

## Subtree commands are missing

A few minimal Git installs lack `git subtree`. The other modes still work. Install the full Git package to get it.

## A folder only has part of the repository

That is a partial folder (the "Only: …" note on its branch line). Use **Change included folders…** in the "…" menu to add what you are missing. To make it a whole clone, run `git sparse-checkout disable` in the folder (**Open in terminal** is in the same menu).

## "Behind 5 (1 in the included folders)"

Sync pulls the whole branch, as Git does, so the first number counts every waiting commit. The number in brackets counts those that touch what you included, which is what the Incoming list shows.

## Archive will not remove the files

Removing a project's files from the vault is offered only when nothing would be lost, and the Archive dialog lists what stands in the way: uncommitted changes, commits that are not on the remote, stashed changes, no remote, or a remote that did not answer. Fix the first one it names and open **Archive…** again. A submodule or subtree can only be archived with its files kept. You can always choose **Keep the files here**.

## Restore says the folder has other files

A removed project's folder now holds only its note. If you have put other files in it since, the plugin will not clone over them. Move them out of the way and restore again.

## A lock file is in the way

The plugin never deletes a lock file. If `index.lock` exists, it waits briefly and then tells you. Check that no other Git program, such as your backup tool, is running, then remove the lock yourself if it is stale.

## Authentication fails

Credentials come from your Git credential helper or SSH agent; the plugin never prompts and never stores them. Make sure `git pull` works for that remote from a terminal. A remote address containing a password is rejected on purpose.

## No pull request list

- It is off by default: turn on *Show open pull requests*.
- GitHub needs the GitHub CLI: install `gh` and run `gh auth login`.
- Forgejo and Codeberg need a token only for private repositories: save one in *Settings > Keychain* and choose it next to the server.
- GitLab and Bitbucket remotes get links but no pull request list.

## A remote has no links

Links are only made for servers the plugin knows. Add yours under *Self-hosted servers*, or press **Add** next to the remote in the view.

## The link report did not appear

- Check that *Check links after a pull moves files* is on.
- Only a pull that moves or renames files produces a report.
- Obsidian has to notice the moved files first. If the vault was closed during the pull, there is nothing to compare.

## Fix links does not appear

Obsidian's *Automatically update internal links* is off, so the plugin will not edit your links. Turn it on in *Settings > Files and links*, or fix the links by hand from the list.
