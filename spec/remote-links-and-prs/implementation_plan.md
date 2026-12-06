---
status: approved
---

# Remote links and pending pull requests

Make the Git Subfolder view point at the remote: a clickable remote, a clickable branch, the latest local and remote commits linked to the remote, and an opt-in list of open pull requests. Links come from the remote address and need no network, and work for GitHub, GitLab, Bitbucket and Forgejo, including self-hosted servers you list in settings. The pull request list uses the GitHub CLI for GitHub and Forgejo's API for Forgejo, with any token kept in Obsidian's secret storage.

**Related documents**
- [Git Subfolder requirements](../git-subfolder/requirements.md)
- [Git Subfolder design](../git-subfolder/design.md)

## User Review Required

> [!IMPORTANT]
> **First use of anything other than Git.** The pull request list makes network calls: GitHub folders run the GitHub CLI (`gh pr list`) using your existing `gh` login, and Forgejo folders call that server's API. It is **off by default** and turned on in settings.

> [!IMPORTANT]
> **Secrets live in Obsidian's secret storage, never in the plugin's files.** A Forgejo access token is chosen in settings through Obsidian's secret picker, which stores only the secret's *name* in this plugin's data. The token itself is read from Obsidian when a call is made, sent only to the host it was set up for, and never written to the log, diagnostics, a link, or the screen. Diagnostics say only "token set" or "not set".

> [!IMPORTANT]
> **Minimum Obsidian version rises from 1.5.0 to 1.11.4**, the first version with secret storage. Anyone on an older Obsidian would no longer be offered updates. I think that's right for a beta, and the alternative is to keep 1.5.0 and switch the token feature off on older versions. Say if you prefer that.

> [!IMPORTANT]
> **Pull request titles, authors and links come from the remote and are untrusted text.** They are shown as plain text only, never as markup, and a pull request link is only made when its address is on the same host and repository as the remote. Otherwise the title is shown without a link.

> [!NOTE]
> **Hosts.** Built in: `github.com`, `gitlab.com`, `bitbucket.org` and `codeberg.org` (a Forgejo server). Anything else, such as your self-hosted Forgejo, is added in settings with the host name, its kind (GitHub, GitLab, Bitbucket or Forgejo) and, if its web address differs from `https://<host>` (a port or a subfolder), that web address. When a folder's remote is on an unlisted host, the view offers a one-click "Treat this host as..." to add it. Forgejo and Gitea share their address layout; I will only claim Forgejo, and Gitea should work if you choose Forgejo as its kind.

> [!NOTE]
> **How Forgejo is called.** The plugin makes the request itself, over `https` only, to the one host the folder uses, and does not follow redirects, so a token can never be sent to another address. The tradeoff is that this path does not use a system proxy. Public repositories work with no token; private ones need an access token that can read repository pull requests.

> [!NOTE]
> **Pull requests per kind.** GitHub (including a self-hosted GitHub Enterprise server listed in settings, which uses `gh` with its own login) and Forgejo are supported. GitLab merge requests and Bitbucket pull requests are not part of this change; those hosts still get remote, branch and commit links.

> [!NOTE]
> **Credentials are never shown or linked.** A remote address containing `user:token@` is cleaned before it is displayed or turned into a link, using the same rule the plugin already applies elsewhere.

> [!NOTE]
> **Latest commit, both lines (your choice).** The view shows your current commit and the remote's latest commit on the tracked branch, on separate lines. A commit that has not been pushed is shown as plain text with a note, because its page would not exist on the remote.

> [!NOTE]
> **Submodule and subtree folders.** A submodule is its own repository, so everything works as for an independent folder. A subtree has no repository of its own, so only the remote and branch links and the last remote commit it recorded are available. There is no separate "local commit" line for it.

## Open Questions

None at this time. The one decision with an alternative, the minimum Obsidian version, is flagged above.

## Proposed Changes

### Hosts and link building (no network)

#### [MODIFY] `src/settings.ts`, `src/ui/settingsTab.ts`; [NEW] `src/core/hosts.ts`
- [x] **TASK-1:** Add `customHosts: { host, kind, webUrl?, tokenSecretId? }[]` and `showPullRequests` (default false) and `ghPath` (default empty) to the settings and `normalizeSettings`, so existing files keep working with no migration. `hosts.ts` holds the built-in hosts (`github.com`, `gitlab.com`, `bitbucket.org`, `codeberg.org` as Forgejo) and `resolveHost(host, settings)`. A host entry is validated and normalised: lowercase, no scheme, path or credentials, an `https` web address only, no duplicates.
- [x] **TASK-2:** Settings page: a "Self-hosted servers" list to add, edit and remove hosts (host, kind, optional web address), and for a Forgejo host a token picker using Obsidian's `SecretComponent`, which stores only the secret's name. Also the pull request toggle with a plain explanation, and the `gh` path field. Raise `minAppVersion` in `manifest.json` (and `versions.json` on release) to 1.11.4.

#### [NEW] `src/core/remoteLinks.ts`
- [x] **TASK-3:** `parseRemote(url, settings)`: recognise `https://`, `ssh://` and `git@host:owner/repo(.git)` forms, including a port, strip any `user:password@`, and resolve the host through `resolveHost`. Returns `{ kind, host, path, webBase }`, or `undefined` for an unlisted host. GitLab group paths with several segments are kept whole.
- [x] **TASK-4:** `remoteUrlFor`, `branchUrlFor`, `commitUrlFor` and `pullUrlFor` per kind: GitHub `/tree/<branch>`, `/commit/<sha>`; GitLab `/-/tree/`, `/-/commit/`; Bitbucket `/src/<branch>`, `/commits/<sha>`; Forgejo `/src/branch/<branch>`, `/commit/<sha>`, `/pulls/<n>`. Branch names are encoded one segment at a time so `feature/x` keeps its slash. Only `https:` addresses are produced.

### Reading the data from Git

#### [MODIFY] `src/core/repo.ts`
- [x] **TASK-5:** `trackedRemote()`: the remote name of the current branch's upstream (`branch.<name>.remote`), else `origin`, else the only remote; returns its cleaned URL.
- [x] **TASK-6:** `latestCommits()`: the current commit (hash, short hash, subject, author, time, and whether the remote contains it, checked with `merge-base --is-ancestor HEAD @{upstream}`) and the upstream's tip commit (same fields). Either is `undefined` when it does not exist.

#### [MODIFY] `src/core/store.ts`
- [x] **TASK-7:** Add `links` and `latest` to `FolderSnapshot`, filled during `refresh` for independent and submodule folders. For subtree folders, build the links from the stored `SubtreeRecord` and show its `lastRemoteSha`. A failure to read either is shown as nothing, never as an error banner.

### Pull requests (opt-in)

#### [MODIFY] `src/git/runner.ts`
- [x] **TASK-8:** Add `runTool(exe, args, options)`: the same process rules as Git calls (argument array, no shell, timeout, abort, process-tree kill, non-interactive environment, `NO_COLOR`, `GH_PROMPT_DISABLED`) for programs other than Git. Logged with a distinct target and the repository name redacted from the log line.

#### [NEW] `src/core/prs.ts`, `src/core/http.ts`
- [x] **TASK-9:** `http.ts`: a small `httpsGetJson(url, { token?, timeoutMs, maxBytes, signal })` over Node's `https`: `https` only, one host, **no redirects followed** (a redirect is reported as an error), a size cap and a timeout, the token sent only as an `Authorization` header, and never included in any error message. Injectable so tests need no network.
- [x] **TASK-10:** `listPullRequests`: for a GitHub-kind remote, `gh pr list --repo [HOST/]OWNER/REPO --state open --limit 20 --json number,title,url,author,isDraft,headRefName,updatedAt`; for Forgejo, `GET <webBase>/api/v1/repos/<owner>/<repo>/pulls?state=open&limit=20` with the token read from Obsidian secret storage at call time. Returns a typed state: `ok` (list, possibly empty), `not-installed`, `not-logged-in`, `needs-token` (private repo, 401/403/404 without a token), `bad-token`, `unsupported-host`, `error` (a first line that never contains the token). Titles and authors stay plain strings; a pull request URL is accepted only on the remote's host and under its repository.
- [x] **TASK-11:** In the store, keep a pull request state per folder. Refresh it after a Sync, after each auto-fetch, and on request, only when the setting is on. At most one call per folder at a time; stale results are dropped; cancelled when the plugin unloads. Diagnostics report only "pull requests: on/off" and "token: set/not set" per host.

### Interface

#### [MODIFY] `src/ui/view.ts`, `src/ui/components.ts`, `styles.css`
- [ ] **TASK-12:** Branch area: the remote shown as a link (`owner/repo`, with the host named), and the branch name as a link to that branch. Real `<a>` elements with an external-link icon, an accessible name such as "Open branch main on GitHub", and keyboard focus. When a link cannot be made, show plain text with a tooltip saying why (no remote, host not listed, not pushed). For an unlisted host, a "Treat this host as..." action that adds it to the settings with the kind you pick.
- [ ] **TASK-13:** Two commit lines, "Yours" and "Remote": short hash as a link, subject, and a relative time. The "Yours" line shows "not pushed" and no link when the remote does not contain the commit.
- [ ] **TASK-14:** A "Pull requests" section, hidden unless the setting is on: a count, a Refresh button, and one row per pull request (`#number`, title, draft badge, author, branch) linking to its page. Empty list and each failure state get one clear sentence, with "Add a token" pointing to the setting for `needs-token` and `bad-token`. Long titles wrap; nothing runs outside the pane.

### Tests and documentation

#### [NEW] `tests/hosts.test.ts`, `tests/remoteLinks.test.ts`, `tests/prs.test.ts`, `tests/http.test.ts`; [MODIFY] `tests/repo.test.ts`, `tests/store.test.ts`, `README.md`, `CHANGELOG.md`
- [ ] **TASK-15:** Unit tests: host validation and normalisation; URL parsing and building for all four kinds and all address forms, including a port, a custom web address with a subfolder, credentials removed, group paths, branch names with slashes and special characters, unlisted hosts, and no `javascript:` or `http:` output. Repo tests on real temporary repositories for the tracked remote and both commit lines, including the unpushed case. Pull request tests with fake tool and HTTP clients for every state, including a foreign URL being rejected, markup in a title staying text, a redirect refused, and the token never appearing in any error, log line or diagnostics. Store tests that pull requests refresh after sync and fetch but not on the status timer, and not at all when the setting is off. One real spawn of a missing program for `not-installed`.
- [ ] **TASK-16:** README section (including how to add a self-hosted server and a Forgejo token) and changelog entry.

## Verification Plan

### Automated Tests
The Vitest suite (`npm test`), with lint, type check and build clean:
1. Every host kind and address form produces the expected links, and credentials never appear in a link or text.
2. The tracked remote follows the upstream, then `origin`, then the only remote.
3. The "Yours" line is flagged unpushed exactly when the remote lacks it.
4. Each pull request state maps to its message, untrusted fields cannot become markup or links off the remote, redirects are refused, and a token never appears in any message.
5. The pull request call runs only after a Sync, after auto-fetch, and on request, and never when the setting is off.

### Manual Verification
1. In a scratch Obsidian instance (run by me): confirm each link's address, that a pushed commit is linked and an unpushed one is not, the pull request section states, and that nothing overflows in a 300px pane.
2. By you, with your real remotes: turn on pull requests; for a GitHub folder press Refresh and confirm an open pull request appears; add your Forgejo server in settings with a token chosen from Obsidian's secrets, and confirm its pull requests appear. Click each link and confirm it opens the right page. A scratch instance has no access to your real servers or secrets, and I can't confirm what opens in your browser.

## Visual design application

No design system or art bible exists for this product, so there was nothing to apply. The new rows reuse the existing view's classes and Obsidian theme variables, and follow the same wrapping rules as the layout fixes.
