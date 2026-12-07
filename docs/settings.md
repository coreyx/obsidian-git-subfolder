# Settings reference

Every setting is under *Settings > Git Subfolder*. Changes save immediately. Where a setting is off by default, the plugin does nothing related to it until you turn it on.

## Git

| Setting | Default | What it does |
|---|---|---|
| Git executable | empty (find it) | Full path to `git`, for an unusual install. |

## Syncing

| Setting | Default | What it does |
|---|---|---|
| Check for new changes every | 5 minutes | Read-only check of each remote. `0` turns it off. |
| Notify when the remote has new commits | on | A notice when a check finds new commits. |
| Pull automatically when it is safe | off | Only for folders with no uncommitted changes where the pull can fast-forward. |
| Update the submodule pointer after syncing | off | Records the new commit in the vault repository for that folder only. |
| When pulling | Merge | Merge or Fast-forward only. Rebase is deliberately not offered. |
| Parallel Git commands | 6 | Most Git commands running at once across all folders, from 1 to 16. Lower it if Obsidian slows down with many folders. |

## Working in a folder

| Setting | Default | What it does |
|---|---|---|
| Commit message template | `update {{folder}} ({{count}} files) {{date}}` | Placeholders: `{{folder}}`, `{{count}}`, `{{date}}`. |
| Confirm before discarding changes | on | Asks before risky actions. |
| Refresh status every | 60 seconds | Catches changes made outside Obsidian by re-reading the folders read longest ago, a batch at a time. A change inside a folder re-reads that folder straight away. Takes effect after restarting Obsidian. |
| Terminal program | empty (automatic) | Used by *Open in terminal*. A program you set is started with the folder as its working directory and nothing else. |
| Show a status-bar item | off | Shows the active folder's state; click it to sync. |

## Links in your notes

These are explained in [Links and sharing](links.md).

| Setting | Default | What it does |
|---|---|---|
| Check links after a pull moves files | on | Read-only. Lists links a pull broke or redirected. |
| Fix links in the folder too | off | Lets *Fix links* also edit the managed folder's own notes. |
| Fix links automatically after a pull | off | Fixes without a preview. Only works while Obsidian's *Automatically update internal links* is on. |
| Warn about links that leave a managed folder | off | A notice and a list for links from a managed folder to files outside it. |

## Remote links and pull requests

| Setting | Default | What it does |
|---|---|---|
| Show open pull requests | off | Lists open pull requests for the selected folder. Makes network calls. |
| GitHub CLI | empty (find it) | Full path to `gh`, for an unusual install. |
| Self-hosted servers | none | Servers beyond GitHub, GitLab, Bitbucket and Codeberg, each with a kind, an optional web address, and for Forgejo a token chosen from Obsidian's secret storage. |

## Safety and support

| Setting | Default | What it does |
|---|---|---|
| Backup folder | empty (a folder in your home directory) | Where copies are saved before anything is deleted. Must be outside your vault. |
| Copy diagnostics | | Copies versions, modes and vault-relative paths. No absolute paths, credentials or note names. |
