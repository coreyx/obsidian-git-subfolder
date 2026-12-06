---
status: draft
---

# Remote links and pending pull requests

Make the Git Subfolder view point at the remote: a clickable remote, a clickable branch, the latest local and remote commits linked to the remote, and an opt-in list of open pull requests. Links come from the remote address and need no network. The pull request list needs the GitHub CLI.

**Related documents**
- [Git Subfolder requirements](../git-subfolder/requirements.md)
- [Git Subfolder design](../git-subfolder/design.md)

## User Review Required

> [!IMPORTANT]
> **First use of anything other than Git.** The pull request list runs the GitHub CLI (`gh pr list`), which makes a network call using your existing `gh` login. The plugin stores no token. It is **off by default** and turned on in settings, per your choice of `gh` as the source.

> [!IMPORTANT]
> **Pull request titles, authors and links come from the remote and are untrusted text.** They are shown as plain text only, never as markup, and a pull request link is only made when its address is on the same host and repository as the remote. Otherwise the title is shown without a link.

> [!NOTE]
> **Which hosts get links.** GitHub, GitLab and Bitbucket, for `https://` and `git@host:path` and `ssh://` remotes. Any other host, including self-hosted ones such as GitHub Enterprise or a private GitLab, gets no links rather than guessed ones. Say if you need a self-hosted host and I'll add a setting for it.

> [!NOTE]
> **Credentials are never shown or linked.** A remote address containing `user:token@` is cleaned before it is displayed or turned into a link, using the same rule the plugin already applies elsewhere.

> [!NOTE]
> **Latest commit, both lines (your choice).** The view shows your current commit and the remote's latest commit on the tracked branch, on separate lines. A commit that has not been pushed is shown as plain text with a note, because its page would not exist on the remote.

> [!NOTE]
> **Submodule and subtree folders.** A submodule is its own repository, so everything works as for an independent folder. A subtree has no repository of its own, so only the remote and branch links and the last remote commit it recorded are available. There is no separate "local commit" line for it.

## Open Questions

None blocking. The self-hosted hosts question above has a default (no links) that I'm proposing to ship, and you can approve that or ask for the setting.

## Proposed Changes

### Link building (no network)

#### [NEW] `src/core/remoteLinks.ts`
- [ ] **TASK-1:** `parseRemote(url)`: recognise `https://`, `ssh://` and `git@host:owner/repo(.git)` forms for GitHub, GitLab and Bitbucket; strip any `user:password@`; return `{ host, owner, repo, webBase }` or `undefined` for unknown hosts. GitLab group paths with several segments are kept whole.
- [ ] **TASK-2:** `remoteUrlFor(r)`, `branchUrlFor(r, branch)` and `commitUrlFor(r, sha)`: the host's own path forms (`/tree/<branch>` and `/commit/<sha>` on GitHub; `/-/tree/` and `/-/commit/` on GitLab; `/src/<branch>` and `/commits/<sha>` on Bitbucket). Branch names are encoded one path segment at a time so `feature/x` keeps its slash and special characters are escaped. Only `https:` addresses are produced.

### Reading the data from Git

#### [MODIFY] `src/core/repo.ts`
- [ ] **TASK-3:** `trackedRemote()`: the remote name of the current branch's upstream (`branch.<name>.remote`), else `origin`, else the only remote; returns its cleaned URL.
- [ ] **TASK-4:** `latestCommits()`: the current commit (hash, short hash, subject, author, time, and whether the remote contains it, checked with `merge-base --is-ancestor HEAD @{upstream}`) and the upstream's tip commit (same fields). Either is `undefined` when it does not exist (no commits, no upstream).

#### [MODIFY] `src/core/store.ts`
- [ ] **TASK-5:** Add `links?: RemoteLinkSet` and `latest?: { local?: CommitLine; remote?: CommitLine }` to `FolderSnapshot`, filled during `refresh` for independent and submodule folders. For subtree folders, build the links from the stored `SubtreeRecord` and show its `lastRemoteSha`. A failure to read either is shown as nothing, never as an error banner.

### Pull requests (opt-in)

#### [MODIFY] `src/git/runner.ts`
- [ ] **TASK-6:** Add `runTool(exe, args, options)`: the same process rules as Git calls (argument array, no shell, timeout, abort, process-tree kill, non-interactive environment, `NO_COLOR`, `GH_PROMPT_DISABLED`), for programs other than Git. Logged with a distinct target and with the repository slug redacted from the log line.

#### [NEW] `src/core/prs.ts`
- [ ] **TASK-7:** `listPullRequests(tool, remote, signal)` runs `gh pr list --repo <owner/repo> --state open --limit 20 --json number,title,url,author,isDraft,headRefName,updatedAt` and returns a typed state: `ok` (list, possibly empty), `not-installed` (program not found), `not-logged-in` (output mentions `gh auth login`), `not-github` (remote is not GitHub), `error` (first line of the error). Titles and authors are kept as plain strings; a pull request URL is accepted only if it is `https` on the remote's host and under its `owner/repo`.
- [ ] **TASK-8:** In the store, keep a pull request state per folder. Refresh it after a Sync, after each auto-fetch, and on request, only when the setting is on. At most one call per folder at a time; stale results are dropped; cancelled when the plugin unloads.

#### [MODIFY] `src/settings.ts`, `src/ui/settingsTab.ts`
- [ ] **TASK-9:** Add `showPullRequests` (default false) and `ghPath` (default empty, meaning find `gh`). Add them to `normalizeSettings` so existing settings files keep working with no migration. Settings page: a toggle with a plain explanation that it uses the GitHub CLI and your login, and a path field.

### Interface

#### [MODIFY] `src/ui/view.ts`, `src/ui/components.ts`, `styles.css`
- [ ] **TASK-10:** Branch area: the remote shown as a link (`owner/repo`, with the host named), and the branch name as a link to that branch. Real `<a>` elements with an external-link icon, an accessible name such as "Open branch main on GitHub", and keyboard focus. When a link cannot be made, show plain text with a tooltip saying why (no remote, host not supported, not pushed).
- [ ] **TASK-11:** Two commit lines, "Yours" and "Remote": short hash as a link, subject, and a relative time. The "Yours" line shows "not pushed" and no link when the remote does not contain the commit.
- [ ] **TASK-12:** A "Pull requests" section, hidden unless the setting is on: a count, a Refresh button, and one row per pull request (`#number`, title, draft badge, author, branch) linking to its page. Empty list, not installed, not signed in, not GitHub and error each get one clear sentence. Long titles wrap; nothing runs outside the pane.

### Tests and documentation

#### [NEW] `tests/remoteLinks.test.ts`, `tests/prs.test.ts`; [MODIFY] `tests/repo.test.ts`, `tests/store.test.ts`, `README.md`, `CHANGELOG.md`
- [ ] **TASK-13:** Unit tests for URL parsing and building (all three hosts and all address forms, credentials removed, group paths, branch names with slashes and special characters, unknown hosts, no `javascript:` or `http:` output). Repo tests against real temporary repositories for the tracked remote and both commit lines, including the unpushed case. Pull request tests with a fake tool runner for every state, including a foreign URL being rejected and markup in a title staying text, plus one real spawn of a missing program for `not-installed`. Store tests that pull requests refresh after sync and fetch but not on the status timer, and not at all when the setting is off.
- [ ] **TASK-14:** README section and changelog entry.

## Verification Plan

### Automated Tests
The Vitest suite (`npm test`), with lint, type check and build clean:
1. Every host and address form produces the expected links, and credentials never appear in a link or text.
2. The tracked remote follows the upstream, then `origin`, then the only remote.
3. The "Yours" line is flagged unpushed exactly when the remote lacks it.
4. Each pull request state maps to its message, and untrusted fields cannot become markup or links off the remote.
5. The pull request call runs only after a Sync, after auto-fetch, and on request, and never when the setting is off.

### Manual Verification
1. In a scratch Obsidian instance (run by me): confirm each link's address, that a pushed commit is linked and an unpushed one is not, the pull request section states, and that nothing overflows in a 300px pane.
2. By you, with your real remote and `gh` login: turn on the setting, press Refresh, and confirm an open pull request appears and its link opens the right page in your browser. A scratch instance cannot judge your real repository, and opening a real browser page is not something I can confirm.

## Visual design application

No design system or art bible exists for this product, so there was nothing to apply. The new rows reuse the existing view's classes and Obsidian theme variables, and follow the same wrapping rules as the layout fixes.
