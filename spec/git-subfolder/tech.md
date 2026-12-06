---
status: approved
---

# Git Subfolder Tech Stack

## Summary
A TypeScript Obsidian desktop plugin, bundled with esbuild into a single `main.js`, that drives the system `git` executable through Node's `child_process.execFile`, builds its UI with Obsidian's own DOM and component APIs (no UI framework), is tested with Vitest against real temporary Git repositories, and is released by a GitHub Actions workflow triggered by a version tag.

## Decisions

### Language and build
**Choice:** TypeScript in strict mode, bundled by esbuild into `main.js` (CommonJS, `obsidian`, `electron` and Node built-ins marked external), following the layout of the official Obsidian sample plugin. `npm` scripts: `dev`, `build`, `test`, `version`.
**Why:** REQ-13.0.1 and 13.0.2 need exactly the three release files from a build script. The sample plugin's toolchain is what BRAT and the community directory expect, so there is nothing unusual for reviewers or contributors. Strict typing matters here because the core logic is parsing Git output and branching on repository states (REQ-1, 5, 6).
**Alternatives considered:** Plain JavaScript (no compile step, but state-machine and parser code is the kind that benefits most from types); webpack or rollup (heavier, no benefit over esbuild for one entry file).

### Git access
**Choice:** The system `git` executable, called with `execFile` and an argument array, never a shell string. Output is read with machine-friendly formats (`status --porcelain=v2 -z`, `rev-list --left-right --count`, `config --null`, `submodule status`). Read-only polling uses `git --no-optional-locks`. Commands run with `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0` for status polling, and `LC_ALL=C` so output parsing is locale-independent. A small per-repository promise queue serializes writes.
**Why:** REQ-1.0.1 requires the system executable with argument lists. Submodule and subtree behavior must match what the user would get on the command line, and `git subtree` ships as a script around `git` itself, so only the real binary can provide it. `execFile` avoids shell quoting problems on Windows paths with spaces or non-ASCII characters (REQ-12.0.3) and removes a command-injection route through folder names. The environment variables serve REQ-11.0.3 (no hanging on a credential prompt), REQ-9.0.6 (polling takes no locks) and robust parsing. The serial queue serves REQ-9.0.5.
**Alternatives considered:** `isomorphic-git` (pure JavaScript and would work on mobile, but has no submodule or subtree support, and mobile is out of scope); `simple-git` (a dependency over `execFile` that adds a shell-ish layer and hides the exact commands, which the setup wizard's plan screen must show, REQ-7.0.4); `nodegit` (native binaries, heavy, poor submodule coverage).

### User interface
**Choice:** Obsidian's own APIs and DOM helpers: an `ItemView` for the main panel, `Modal` for the setup and teardown wizards, `Setting` for the settings tab, `Menu` for context menus, `Notice` for transient messages, and `addRibbonIcon`, `addCommand` and `addStatusBarItem` for entry points. Small view functions render from a plain state object; styles use Obsidian CSS variables in `styles.css`.
**Why:** REQ-3.0.5 and 3.5 require theme-correct, native-feeling UI, and REQ-12.0.4 needs accessibility, which native components give for free. With no framework the bundle stays small and there is nothing to keep patched. The UI is a handful of panels (status list, diff, wizard steps), which does not justify a framework.
**Alternatives considered:** Svelte or React (better for large reactive UIs, but adds a build plugin, a runtime and a version-upgrade burden for a small interface; can be revisited if the UI grows).

### State and settings
**Choice:** Plugin settings via `loadData` / `saveData`, holding the managed-folder registry (path, mode, subtree remote, branch, squash flag) and the options in REQ-11.0.1. Repository state is never cached across sessions; it is read from Git each time.
**Why:** Git is the source of truth (REQ-1.0.4), so the registry stores only what Git cannot: which folders the user chose, and the subtree remote and branch that `git subtree` does not remember itself (REQ-6.0.1).
**Alternatives considered:** Writing metadata into the vault or the parent repository (would modify the parent, against REQ-9.0.2, and would be committed into backups).

### Change detection
**Choice:** Obsidian's vault events (`create`, `modify`, `delete`, `rename`) filtered to managed paths, with a debounced refresh, plus a low-frequency timer set from settings. Folders that Obsidian does not index (such as a nested `.git` directory) are never watched.
**Why:** REQ-4.0.6 asks for refresh when files change, and this keeps it event-driven and cheap, matching REQ-12.0.2. Obsidian does not surface changes inside `.git`, so the timer covers changes made from the command line.
**Alternatives considered:** `fs.watch` or `chokidar` (extra dependency, platform quirks, duplicates what the vault already reports).

### Testing
**Choice:** Vitest, running in Node. Tests create real temporary Git repositories (parent, nested, and local bare remotes) using `git` itself, and exercise the Git layer, state detection, the wizard planners and the safety rules. The `obsidian` module is mocked at the edges, with UI code kept thin. A recording wrapper logs every command issued, so tests can assert REQ-9's forbidden-command rule (acceptance 9.3). In-app checks use the project's `obsidian-plugin-testing` skill against a throwaway Obsidian instance.
**Why:** The risks are in Git behavior, not in rendering, so tests that run real Git in temporary directories catch what mocks would hide. This is full-tier work, so the coverage targets in the testing standards apply, with the safety and teardown logic as critical code (90 to 100%).
**Alternatives considered:** Jest (slower start, extra TypeScript configuration); mocking `execFile` throughout (fast, but would not catch real Git edge cases such as lock files and subtree behavior).

### Linting and formatting
**Choice:** ESLint with `typescript-eslint` and the Obsidian plugin lint rules where available, plus the existing formatting conventions of the sample plugin.
**Why:** The Obsidian community review checks for specific practices (no `innerHTML`, clean unload, no global `app`); linting these early keeps a later directory submission open.
**Alternatives considered:** No linter (faster start, but leaves those checks to a reviewer).

### Release and CI
**Choice:** A GitHub Actions workflow that, on a pushed tag, installs with `npm ci`, runs lint and tests, builds, verifies the tag equals the `manifest.json` and `package.json` versions, and creates a GitHub release with `main.js`, `manifest.json` and `styles.css`, marked as a prerelease when the version has a suffix. A version script updates `manifest.json`, `package.json` and `versions.json` together. The first release is cut locally with the `gh` CLI if Actions is unavailable on the repository.
**Why:** REQ-13.0.3 to 13.0.6 require an exact tag match, three assets, a prerelease flag and a pre-release check; doing it in one scripted path makes the match mechanical. Linux in CI also covers REQ-12.2.
**Alternatives considered:** Manual releases only (error-prone on tag and asset names); release-please or semantic-release (more machinery than a one-package plugin needs, though the Conventional Commits history would allow it later).

### Dependencies
**Choice:** Runtime dependencies: none beyond `obsidian` (types and API, supplied by the host). Development dependencies: `typescript`, `esbuild`, `vitest`, `eslint` with `typescript-eslint`, `@types/node`, and `builtin-modules` if the sample build script needs it.
**Why:** Zero runtime dependencies means nothing to audit or keep patched in shipped code, and a smaller attack surface for a plugin that runs an external executable.
**Alternatives considered:** A diff-rendering library (the diff view can render unified diff text directly with simple line classes).

## Constraints & risks
- **obsidian-git interplay (verified from its source, v2.44.0).** It stages with `git add -A` for the whole repository, which turns an unexcluded nested repository into a bare gitlink with no `.gitmodules` entry (reproduced with Git 2.55). It also has an "update submodules" option that commits and pushes inside submodules on every backup. This is why independent mode (exclusion through `.git/info/exclude`) is the default, and why the plugin reads obsidian-git's `data.json` read-only to detect that option. It supports a custom `gitDir` and `basePath`; the plugin does not follow `GIT_DIR` and reports which repository it used.
- **Desktop only.** Node `child_process` and a local `git` are unavailable on mobile, so the manifest must carry `isDesktopOnly: true` (REQ-1.0.8, 1.5). The plugin should avoid importing Node modules at the top level in a way that would break loading on mobile; load them lazily.
- **`git subtree` availability.** It is distributed with Git but is a contrib command, and is absent from some minimal installs. REQ-1.0.7 handles this with graceful degradation. Behavior also differs somewhat between Git versions, so tests record the version, and the minimum Git version will be set in `design.md` after checking which options are used.
- **`git subtree push` speed.** It rescans history and can be slow on large repositories. The UI needs a long-running progress state and cancellation (design decision).
- **Windows specifics.** Long paths, the executable's location (`git.exe` versus a shim), and CRLF warnings. The Git layer must normalize paths to forward slashes for Git, and the executable path setting is the escape hatch.
- **Credentials.** The plugin relies on the user's credential helper and SSH agent (REQ-11.0.2). Non-interactive operation means a misconfigured remote fails with a message instead of prompting, which is intended but should be explained clearly.
- **Private repository and BRAT.** `coreyx/obsidian-git-subfolder` is private. BRAT can install from a private repository only with a GitHub token. This is documented in the README and flagged to the user, and visibility is not changed (REQ-13.0.7).
- **Licensing.** The plugin is MIT licensed (decided with the user); the `LICENSE` file carries the copyright line REQ-13.0.5 requires. All planned dependencies are MIT or Apache-2.0 licensed development tools, and none are shipped in `main.js` apart from the esbuild helpers.
- **Tool versions.** Exact versions will be pinned from the registry at implementation time rather than recalled from memory here.
