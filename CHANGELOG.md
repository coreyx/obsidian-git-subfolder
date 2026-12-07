# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0-beta.9] - 2026-12-06

### Added
- Built for about 50 active folders: a global limit on running Git commands (setting *Parallel Git commands*, 6), an edit re-reads only its own folder, the slow refresh reads the folders read longest ago first, and automatic checks of remotes run a few at a time with a pause between them and no overlapping rounds.
- **Switch folder…** command with each folder's state, and state markers in the folder list with folders that need attention first.
- **Archive…**: stop managing a project and keep its files, or (independent folders, when nothing would be lost) copy it to the backup folder, remove it from the vault and leave a note with links to its remote, branch, last commit and pull requests. Archived projects are listed in the view, restored with **Restore** or **Restore archived project…**, and the note's generated section is kept current without touching text you add around it.

## [0.1.0-beta.8] - 2026-12-07

### Fixed
- "Open in terminal" did nothing on Windows: the terminal was started with no input attached and closed at once. It now opens in its own window.

## [0.1.0-beta.7] - 2026-12-06

### Added
- Include only part of a repository: the setup wizard can clone a remote so only chosen folders and files are written into the vault (using Git's sparse checkout), with the SpecDevShip folders optionally included, an option to skip downloading other files' contents, and "Change included folders…" to adjust later. Incoming, latest commits and the link check look only at what is included.

## [0.1.0-beta.6] - 2026-12-06

### Added
- Optional (off by default) warning when a note inside a managed folder links to a file outside it, since others who get the repository will not have that file: a notice per note when its set of outside links changes, a list in the view, and a per-folder "Don't warn for this folder".
- After a pull that moves or renames files, a read-only "Links need attention" check lists links that stopped working, links that now point at a different note, and links to removed files, for wikilinks and Markdown links. Canvas files that mention moved files are listed.
- "Fix links…" previews and repairs those links in the vault's own notes (the managed folder's notes too if you choose), keeping each link's style and your link format, with "Undo last link fix". Optional automatic repair is off by default, and nothing is edited when Obsidian's "Automatically update internal links" is off.

## [0.1.0-beta.5]

### Added
- A button next to the folder picker that opens the folder's note (`Folder/Folder.md`), or creates it when there is none.
- "Open in terminal" in the "…" menu, with a Terminal program setting.

## [0.1.0-beta.4]

### Added
- The remote, the branch and the latest commit (yours and the remote's) are links to their pages on GitHub, GitLab, Bitbucket, Codeberg or a self-hosted server you list in settings. An unpushed commit says so instead of linking.
- Optional list of open pull requests (off by default): GitHub through the GitHub CLI, Forgejo through its API with a token kept in Obsidian's secret storage.
- A button to add an unlisted server from the view.
- "Show folder in system explorer" in the "…" menu.
- An "Open note" button on each changed Markdown file in the Changes list, which opens the note in Obsidian.

### Fixed
- A file Git lists as modified when its content is identical to the last commit (a stale index, seen with line-ending conversion on Windows) no longer shows in the Changes list.

### Changed
- Requires Obsidian 1.11.4 or later, for secret storage.
- The subtree card shows the remote address with any credentials removed.

## [0.1.0-beta.3]

### Fixed
- The branch list now opens next to the menu you used instead of at the middle of the window.
- The branch, tracking remote and ahead/behind text is spaced instead of running together.
- Long diff lines and long file names wrap instead of running outside the view.

## [0.1.0-beta.2]

### Added
- Submodules that already exist in the vault are found at startup and can be added with one click, without changing anything in Git.
- A new "Already set up in my vault" source in the setup wizard adopts an existing submodule or subtree. For a subtree it records the remote and branch, which Git does not remember. Nothing in the vault repository changes.

## [0.1.0-beta.1]

First public beta.

### Added
- A view, ribbon button and commands for folders of the vault that are their own Git repositories.
- Three modes: independent (kept out of the vault repository, the default), submodule and subtree.
- One-click Sync: fetch, pull what is incoming, push what is outgoing. Incoming commits and files are listed before you pull. Optional background checking and safe auto-pull.
- Status, stage, commit, diff, discard, branch switching, pull and push for each folder.
- Guided setup for a new folder, an existing repository or a remote address, with every command shown before it runs.
- Guided teardown from any mode: finish and keep the files, finish and remove the folder, keep as independent, or stop managing. A copy is saved outside the vault before anything is deleted.
- One-click repair for a nested repository the vault repository would record as a broken embedded repository.
- Read-only awareness of the obsidian-git plugin.
