# Walkthrough: Remote links and pull requests

The view now shows where each folder lives and links to it: the remote, the branch, and the latest commit (yours and the remote's), on GitHub, GitLab, Bitbucket, Codeberg or a self-hosted server listed in settings. An opt-in section lists open pull requests, from the GitHub CLI for GitHub and from the server's API for Forgejo, with the token kept in Obsidian's secret storage.

## What Was Implemented

### 1. Hosts and links
- **`src/core/hosts.ts`, `src/core/remoteLinks.ts`**: the built-in and user-listed servers, parsing of `https`, `ssh` and `git@` remotes (credentials dropped, ports and sub-folders handled), and building of branch, commit and pull request addresses. Only `https` addresses are ever produced; unknown hosts, `http` and local paths get no link.
- **`src/settings.ts`, `src/ui/settingsTab.ts`**: pull request toggle, GitHub CLI path, and a Self-hosted servers list with an add form and a token picker (Obsidian's `SecretComponent`) for Forgejo. Only the secret's name is saved.

### 2. Reading the remote
- **`src/core/repo.ts`, `src/core/store.ts`**: the tracked remote, and the latest local and remote commit per folder (with "pushed" and, for a subtree, only the last remote commit seen). Remote addresses are redacted.
- **`src/git/runner.ts`, `src/core/http.ts`, `src/core/prs.ts`**: a tool runner (no shell, 8 MiB cap, timeout, cancel), an `https`-only client (no redirects, size cap, token never in errors), and the pull request lookup with a state for every failure.
- **`src/core/store.ts`, `src/app.ts`, `src/main.ts`**: lookups after sync and after each fetch, one per folder at a time, stale answers dropped, cancelled on shutdown, never on the status timer, nothing when the setting is off. Diagnostics say only whether pull requests are on and whether each server's token is set.

### 3. View
- **`src/ui/view.ts`, `src/ui/components.ts`, `src/core/latest.ts`, `styles.css`**: real `<a>` links with accessible names, plain text with a reason when there is nothing to link, "Yours" and "Remote" commit rows ("not pushed" and no link for an unpushed commit), the pull request section, and an "Add <server>…" button for an unlisted server.

## Verification & Test Results

### Automated Tests
Full suite (Vitest, real temporary Git repositories, fake tool and HTTP clients): 405 tests, **Passed**; `tsc` and lint clean. These cover address parsing and building for all four kinds, credentials never kept, the tracked remote and both commit lines (including unpushed), every pull request state, a foreign pull request address being rejected, markup in a title staying text, a redirect refused, tokens never in errors, logs or diagnostics, and refresh timing in the store.

### In Obsidian (separate instance, Obsidian 1.13.7, scratch vault)
- Remote, branch and pushed-commit links have the expected `https` addresses and accessible names: **Passed**.
- An unpushed commit shows "not pushed" with no link: **Passed**.
- Pull requests with fake `gh` answers: list with count, draft badge, author and branch; a markup-looking title stays text; "not signed in" and "none open" sentences: **Passed**.
- A 300 px wide pane has no horizontal overflow: **Passed**.
- A link click opens exactly one `https` address: **Passed**.
- An unlisted server shows its address, "not listed" and an Add button; adding it makes the links appear; adding it twice is refused with a reason: **Passed**.
- Settings page shows the new section and the token picker on a Forgejo row; diagnostics show "on" and "token not set" without the server name: **Passed**.
- The pull request section is hidden when the setting is off: **Passed**.

## Deviations from the plan
- "Pushed" is decided with `git branch -r --contains <sha>` rather than `merge-base --is-ancestor`, which handles a remote with several branches correctly.
- The plugin builds every pull request link itself from the number and the known host, and never uses an address from the server's answer.
- `http` remotes are refused rather than upgraded.
- The version was bumped to 0.1.0-beta.4 early, because raising `minAppVersion` needs a matching `versions.json` entry.

## Manual Verification
These need a real account and cannot be automated here:
1. With the GitHub CLI installed and signed in (`gh auth login`), turn on *Show open pull requests* for a folder whose remote is on GitHub and press Refresh: its open pull requests appear and each link opens the pull request.
2. For a Forgejo server: add it under Self-hosted servers, save an access token in Obsidian's secret storage, choose it on that row, then Refresh. Without a token a private repository should say it needs one; with a wrong token it should say the token was not accepted.

## Follow-ups
- GitLab and Bitbucket pull request lists were out of scope.
- The Windows CI result for recent commits has not been confirmed.
