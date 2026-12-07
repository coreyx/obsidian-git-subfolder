# Git Subfolder

An Obsidian plugin for vault folders that are their own Git repositories, for example a folder an AI agent works in and pushes to a private remote. It gives you a panel to see what changed, a one-click **Sync**, and guided setup and teardown, without ever touching your vault's own backup history.

Desktop only. It runs the `git` already installed on your computer.

## The three modes

| Mode | What your vault's repository records | Use it when |
|---|---|---|
| **Independent** (default) | Nothing. The folder is kept out through `.git/info/exclude` (or `.gitignore`, if you choose). | You back the vault up with something like obsidian-git and do not want the agent's commits in that history. |
| **Submodule** | A pointer to the folder's current commit, not its files. | You want the vault to remember which version of the folder it had, and restoring elsewhere can fetch it from the remote. |
| **Subtree** | The folder's files, as ordinary files in the vault's history, with `pull` and `push` to a remote on request. | You want the files in your vault history and a remote to exchange work with. |

Not sure? Pick Independent.

New here? See the [getting started guide](docs/getting-started.md).

## Syncing

**Sync** fetches, pulls what is incoming and pushes what is outgoing, in one press. Before you pull, the **Incoming** list shows the remote's new commits and the files they change, with diffs. A pull that ends in conflicts stops before anything is pushed.

In the Changes list, the note button next to a changed Markdown file opens that note in Obsidian. The button next to the folder picker opens the folder's note, a note inside the folder with the folder's name (`Agent/Agent.md`); when there is none it creates one, an empty file that shows as a new change until you commit it. The "…" menu has **Show folder in system explorer** and **Open in terminal**, which opens Windows Terminal or PowerShell, Terminal, or the first terminal found on Linux in the folder; set your own program under *Terminal program* in settings.

Optional, in settings: check remotes every few minutes (read-only; no file changes), a notice when the remote has new commits, and pulling automatically only when a folder is clean and the pull can fast-forward.

Commands (command palette): open the view, set up a folder, sync the active folder, sync all, check all for new changes, pull, push, commit, refresh, copy diagnostics.

## Links and pull requests

The view shows where each folder lives: the remote, the branch (a link to that branch on the remote), and the latest commit, once for your folder and once for the remote, each linked to its page. A commit you have not pushed yet says "not pushed" and has no link. GitHub, GitLab, Bitbucket and Codeberg are built in. Links are only ever made for `https` pages of servers the plugin knows, and a password in a remote address is never shown.

**Your own server.** Add it under *Remote links and pull requests > Self-hosted servers* in settings (name, and GitHub, GitLab, Bitbucket or Forgejo as its kind), or press the **Add** button next to an unlisted remote in the view. If it uses a port or a sub-folder, fill in its web address too.

**Pull requests** are off by default because they make network calls. Turn on *Show open pull requests* to list them for the selected folder, refreshed after a sync, after a check for new changes, and with the Refresh button.
- **GitHub:** uses the GitHub CLI (`gh`) and its login. Run `gh auth login` once. Set the path to `gh` in settings if it is not found.
- **Forgejo (including Codeberg and your own server):** calls the server's API. Public repositories need no token. For a private one, create an access token on the server that can read the repository, save it in Obsidian's secret storage (*Settings > Keychain*), then choose that secret next to the server in this plugin's settings. The plugin keeps only the secret's name, never the token, and only sends it to that server over `https`.
- GitLab and Bitbucket remotes get links but no pull request list.

## Links after a pull

Obsidian rewrites links when you move or rename a note inside the app, but not when a file is moved by Git, a script or another tool. After a pull that moves or renames files, the plugin compares your vault's links before and after, using the renames Git reports, and shows **Links need attention**: links that stopped working, links that now quietly point at a different note with the same name, and links to files the pull removed. Each entry opens its note at the link. Canvas files that mention a moved file are listed, not edited. This check is read-only and works for wikilinks and Markdown links in any link format.

**Fix links…** shows every change as old text and new text, with a checkbox for each, before anything is written. A repaired link keeps its style (wikilink or Markdown, alias, heading, embed) and follows your vault's link format. It only appears when Obsidian's *Automatically update internal links* is on; switch that off and the plugin never edits your links. By default only notes outside the managed folder are fixed; *Fix links in the folder too* adds the folder's own notes, which leaves uncommitted changes. *Fix links automatically after a pull* is off by default. **Undo last link fix** restores the last repair. Renames Git does not report, such as a moved note that was also heavily edited, are reported but not repaired.

## Links that leave a shared folder

If you share a managed folder (with a teammate, an AI agent or another machine), a link from a note inside it to a file outside it will break for them, because they do not have that file. Turn on **Warn about links that leave a managed folder** (off by default) and the plugin shows a short notice when you edit such a note, once until the set of outside links changes, and lists them under **Links that leave this folder** in the view, each opening its note at the link. This covers wikilinks, Markdown links, embeds and attachments, in any link format. Links to files inside the folder, web addresses and links that do not resolve are not reported. **Don't warn for this folder** silences one folder. The check only reads; it never edits a note.

## Include only part of a repository

When you only want some of a repository in your vault, such as the `docs/` folder and `README.md` of a code repository, choose **Include only part of the repository** in the setup wizard (Independent folders cloned from a remote address). Name the folders and files you want, one per line; only those are written to the folder, and the rest of the repository stays out of your vault. The SpecDevShip folders (`spec`, `analysis`, `investigations`, `pre-production`) can come along automatically, including ones the repository only gets later. Files keep their place in the repository, so `docs/a.md` is at `<folder>/docs/a.md`. The Incoming list, latest commits and link checks look only at what you included, **Sync** still pulls the whole branch, and **Change included folders…** in the "…" menu adds or removes entries later. See [Getting started](docs/getting-started.md#including-only-part-of-a-repository).

## Many projects, and archiving

The plugin is designed to keep about 50 active folders responsive. A global limit on how many Git commands run at once (*Parallel Git commands*, 6 by default) keeps a long list from starting hundreds of processes together, an edit in one folder re-reads only that folder, and automatic checks of the remotes run a few at a time, spread out, with the folder checked longest ago first. **Switch folder…** (command palette) searches your folders and shows each one's state, with the ones that need attention first, and the folder list in the view is ordered the same way.

For projects you are not working on, choose **Archive…** in the "…" menu. You can **keep the files** where they are and stop managing the folder, or **remove them from the vault**: the folder is copied to your backup folder, deleted, and replaced by a note named like the folder (`Folder/Folder.md`) that links to the remote, branch, last commit and pull requests. Removal is offered only for independent folders, and only when nothing would be lost: no uncommitted changes, no unpushed commits, no stashes, and a remote that answers. Archived projects are listed under **Archived** in the view and cost nothing; **Restore** (or the command **Restore archived project…**) lists a kept folder again, or clones a removed one to the same place with the same included folders. The plugin rewrites only the marked section of the note, so text you add around it is kept.

## Settings at a glance

Under *Settings > Git Subfolder*. The [settings reference](docs/settings.md) has defaults and details.

- **Git:** Git executable.
- **Syncing:** check for new changes every N minutes (5), notify on new commits (on), pull automatically when safe (off), update the submodule pointer after syncing (off), merge or fast-forward only when pulling, parallel Git commands (6).
- **Working in a folder:** commit message template, confirm before discarding (on), refresh interval, Terminal program, status-bar item (off).
- **Links in your notes:** check links after a pull (on), fix links in the folder too (off), fix links automatically after a pull (off), warn about links that leave a managed folder (off).
- **Remote links and pull requests:** show open pull requests (off), GitHub CLI path, self-hosted servers.
- **Safety and support:** backup folder, copy diagnostics.

More: [Getting started](docs/getting-started.md), [Links and sharing](docs/links.md), [Troubleshooting](docs/troubleshooting.md).

## Setting up and finishing a folder

Submodules your vault already has are found when the plugin loads, and one click adds them. For an existing subtree, choose **Already set up in my vault** in the wizard and enter its remote and branch.

The setup wizard asks one question at a time (folder, goal, source, details) and then shows every command and file effect before anything runs. The source can be a new repository, a repository already in the folder, or a remote address to clone.

Finishing works from any mode:

- **Finish and keep the files** leaves ordinary files with no repository, no `.gitmodules` entry, no exclusion and no pointer. Your next backup records them, including the agent's work.
- **Finish and remove the folder** deletes it and every trace in the vault repository, after typing the folder's name.
- **Keep as independent** and **Stop managing only** are available too.

Before anything is deleted, a copy of the folder and its repository is saved outside the vault (the folder is configurable). No commit is made in your vault repository unless you tick the option.

## Safety

The plugin never runs `add -A`, `reset`, `clean` or `stash` on your vault repository, and every command it does run there is limited to the managed folder's path. Commits it makes in the vault repository include only that folder, so files you or your backup tool staged stay staged. It never deletes a lock file; if one exists it waits briefly and then tells you.

## Working with obsidian-git

Nothing is required of obsidian-git, and this plugin never changes it. If it is installed, the plugin reads its saved settings (read-only) to give accurate notes, for example that its **update submodules** option commits and pushes inside submodules on every backup, or that a nested repository that is not excluded would be recorded as a broken embedded repository. Independent mode avoids both.

## Limits

- `git subtree pull` requires a completely clean vault repository. If your backup tool has uncommitted changes pending, the plugin says which files and waits for you. Subtree push does not have this limit.
- Subtree operations need `git subtree`, which a few minimal Git installs lack. Other modes still work.
- Credentials come from your Git credential helper or SSH agent. The plugin never prompts and never stores them; a subtree remote address containing a password is rejected, and passwords are hidden from logs and diagnostics.
- Link repair and the outbound warning cover wikilinks and Markdown links in any link format. The repair was tested with Markdown links in the relative format and wikilinks in the shortest format; other combinations follow your vault's settings but have had less testing. Frontmatter links and Canvas files are listed but never repaired, and a rename Git does not detect (a moved note that was also heavily edited) is reported, not repaired.
- About 50 active folders is the design target. More still works, but each refresh and check takes longer; archive the projects you are not working on. Removing an archived project's files is for independent folders only, and a restore needs its remote to be reachable. Ignored files are in the backup copy, not in a restore.
- A partial folder is Independent only: a subtree always takes the whole remote, and a submodule's pointer covers the whole repository. Getting a repository's subfolder at the top of a vault folder (so `docs/a.md` becomes `<folder>/a.md`) is not supported; that needs `git subtree split`.
- `git subtree push` can be slow on a large history. It shows progress and can be cancelled.

## Install with BRAT

1. Install the **BRAT** community plugin and enable it.
2. In BRAT, choose **Add Beta plugin** and enter `coreyx/obsidian-git-subfolder`.
3. If the repository is private, BRAT needs a GitHub personal access token with read access to it (BRAT settings).
4. Enable **Git Subfolder** in Community plugins.

## Development

```
npm ci
npm run build   # type check and bundle main.js
npm test        # runs real Git in temporary repositories
npm run lint
```

Releases are made by pushing a tag equal to the version in `manifest.json` (no leading `v`); the workflow checks the match and publishes `main.js`, `manifest.json` and `styles.css`, as a prerelease when the version has a suffix such as `-beta.1`.

## License

MIT. See [LICENSE](LICENSE).
