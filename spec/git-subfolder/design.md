---
status: draft
---

# Git Subfolder Design

## Summary
The plugin is three layers. A **Git layer** runs the system `git` through one guarded, serialized, logged runner. A **core layer** turns Git facts into a classified folder state, runs everyday operations per mode, and builds **plans** (an ordered list of commands and file effects) for setup and teardown, which one executor runs. A **UI layer** renders state and plans using Obsidian's native views and modals. Git is always the source of truth; the plugin's only stored data is the list of folders the user chose and the subtree remote details Git does not keep. Safety toward the parent repository is enforced in code, not by convention: the parent can only be touched through a small set of typed, path-scoped operations.

## Architecture

```mermaid
flowchart TD
  subgraph UI["UI layer (src/ui)"]
    Ribbon[Ribbon, commands, context menu, status bar]
    View[GitSubfolderView - ItemView]
    Wiz[SetupWizard / FinishWizard - Modals]
    Settings[SettingsTab]
  end
  subgraph Core["Core layer (src/core)"]
    Store[FolderStore - snapshots + events]
    Detect[detect.ts - environment and folder classification]
    Repo[RepoService - status, stage, commit, pull, push, branches, diff]
    ModeOps[SubmoduleOps / SubtreeOps / IndependentOps]
    Plan[Planners - setup and finish plans]
    Exec[PlanExecutor - run, stop on failure, report]
    Excl[ExcludeFile - one-line add/remove]
    Arch[Archive - backup and archive copies]
    OG[ObsidianGitProbe - read-only]
  end
  subgraph Git["Git layer (src/git)"]
    Runner[GitRunner - execFile, env, timeout, cancel]
    Queue[RepoQueue - one writer per repo]
    Guard[ParentGuard - typed parent ops + deny list]
    Parse[parsers - porcelain v2, rev-list, submodule status]
    Locks[LockCheck - index.lock, merge/rebase state]
    Log[CommandLog - redacted ring buffer]
  end
  UI --> Store
  UI --> Plan
  Store --> Detect
  Store --> Repo
  Repo --> ModeOps
  Plan --> Exec
  Exec --> Guard
  ModeOps --> Guard
  Detect --> Runner
  Repo --> Runner
  Guard --> Queue --> Runner
  Runner --> Log
  Runner --> Parse
  Guard --> Locks
  Plan --> Excl
  Plan --> Arch
  Detect --> OG
```

### Source layout
```
src/
  main.ts                 plugin lifecycle, registers views/commands/ribbon, owns FolderStore
  settings.ts             settings schema, defaults, load/save, migration
  git/
    runner.ts             GitRunner: execFile, env, timeout, AbortSignal, process-tree kill, stdin
    queue.ts              RepoQueue: per-repo promise chain
    guard.ts              ParentGuard: typed parent operations and the deny list
    locks.ts              LockCheck
    parse.ts              pure parsers
    errors.ts             GitError and classification from stderr
    log.ts                CommandLog with credential redaction
  core/
    paths.ts              vault/repo-root/folder path model
    detect.ts             detectEnvironment(), classifyFolder()
    store.ts              FolderStore: per-folder snapshot, refresh scheduling, events
    repo.ts               RepoService
    submodule.ts          SubmoduleOps
    subtree.ts            SubtreeOps
    exclude.ts            ExcludeFile
    plan.ts               Plan types and PlanExecutor
    plans/setup.ts        setup planners, one per mode
    plans/finish.ts       teardown planners, one per mode and outcome
    archive.ts            Archive
    ogit.ts               ObsidianGitProbe
    commitMessage.ts      message template and suggestion
  ui/
    view.ts               GitSubfolderView
    components.ts         small render helpers (change list, banners, buttons)
    wizard.ts             SetupWizard and FinishWizard modals
    planView.ts           shared "here is exactly what will happen" renderer
    settingsTab.ts
    folderPicker.ts       FuzzySuggestModal for vault folders
    statusBar.ts
tests/                    Vitest + fixtures that build real repositories
```

### Path model
Git paths are relative to the **repository root**, not the vault, and the root may be above the vault (REQ-1.0.3). `paths.ts` resolves once per environment check: `vaultAbs` (from the vault adapter), `repoRoot` (`git rev-parse --show-toplevel` run in the vault), and `vaultOffset` (posix relative path from root to vault, possibly empty). A managed folder is stored vault-relative (`Agents/Notes`). Every Git call derives `folderRepoRel = join(vaultOffset, folder)` and uses `-C <repoRoot>` with `--` pathspecs, normalized to forward slashes. Paths with spaces or non-ASCII characters are always passed as separate arguments or by `-z` NUL-separated stdin, never composed into strings.

## Key design decisions

### D1. Folder state comes from Git facts, never from the registry
`classifyFolder` reads Git on every refresh and returns a `FolderState`. The registry only says which folders the user cares about.

```mermaid
flowchart TD
  A[folder exists?] -- no --> Missing
  A -- yes --> B{parent repo?}
  B -- no --> C{own .git?}
  C -- yes --> NoParentRepo[standalone, no parent]
  C -- no --> NotApplicable
  B -- yes --> D{gitlink 160000 in parent index at path?}
  D -- yes --> E{entry in .gitmodules?}
  E -- yes --> Submodule[submodule, initialized or not]
  E -- no --> BrokenGitlink[exposed: broken gitlink]
  D -- no --> F{own .git?}
  F -- yes --> G{ignored by parent? check-ignore}
  G -- yes --> Independent
  G -- no --> H{parent tracks files under path?}
  H -- yes --> Conflict[tracked and nested: needs resolution]
  H -- no --> Exposed[exposed nested repository]
  F -- no --> I{tracked files + git-subtree-dir in history or registry subtree record?}
  I -- yes --> Subtree
  I -- no --> Plain
```

`Exposed` and `BrokenGitlink` both raise the warning of REQ-9.0.10. The state includes `reasons[]` so the UI can show why (for example "own `.git`, not excluded").

**Why:** REQ-1.0.4 and acceptance 1.2 require classification that matches what Git would do. A registry-based state goes stale the moment the user runs Git by hand. **Alternative:** trust the registry (simpler, wrong after any outside change).

### D2. Parent safety is enforced by construction (ParentGuard)
Nothing outside `git/guard.ts` may spawn a Git process against the parent. The guard exposes **typed operations**, each of which takes a folder and builds its own arguments with a pathspec:

`readStatus`, `stagePaths`, `unstagePaths`, `commitPaths`, `restorePaths`, `removeFromIndex` (`rm -r --cached -- <path>`), `submoduleAdd`, `submoduleDeinit`, `submoduleSync`, `submoduleUpdate`, `subtreeAdd`, `subtreePull`, `subtreePush`, `readQuery`.

A backstop **deny list** runs inside the runner for any parent call, throwing before spawn when the arguments contain `add -A` / `add --all` / `add .` without a pathspec under the folder, `commit -a`, `commit` without explicit paths, `reset` (any), `clean`, `stash`, `checkout .`, `restore .`, or `rebase`. The `CommandLog` records every command with a `target: "parent" | "nested"` tag, which lets tests assert acceptance 9.3 and 9.1 by replaying a scenario and scanning the log.

**Why:** REQ-9 is the product's trust boundary, since the vault repo is the user's backup. A convention would not hold across contributors or later changes. **Alternative:** a lint rule or code review only (no runtime protection).

### D3. Commits in the parent never include other staged files
For subtree folders, committing must not sweep up whatever else is staged (obsidian-git or the user may have staged unrelated files). `commitPaths` computes the staged files **under the folder** with `git diff --cached --name-only -z -- <path>` and commits exactly those with `git commit -m <msg> --only --pathspec-from-file=- --pathspec-file-nul` (list sent on stdin). If nothing is staged under the folder it refuses. Staging a new untracked file uses `git add -- <file>` first, so it is a known path to `--only`.

**Why:** REQ-9.0.2 and acceptance 9.1. Plain `git commit` commits the whole index. `commit -- <folder>` alone would also commit unstaged edits under the folder and ignore the user's staging choices. **Alternative:** temporary index (`GIT_INDEX_FILE`), more complex and risky with concurrent tools.

### D4. Independent mode is the default, and it uses `.git/info/exclude`
The folder is excluded from the parent with one line, `/<escaped folder path>/`, appended to the file reported by `git rev-parse --git-path info/exclude` (correct for worktrees and a custom git dir). The line added is recorded in the registry (`excludeLine`), so removal deletes exactly that line and nothing else (acceptance 9.8, 10.4). An option writes to the parent's `.gitignore` instead. Pattern characters (`\`, `*`, `?`, `[`, leading `#` or `!`, trailing space) are escaped. Verified with Git 2.55: an excluded nested repository is skipped by `git add -A` and does not appear in `git ls-files` (design-time check; repeated in tests).

**Why:** the user's use case (agents work through a private remote while obsidian-git backs up the vault with `add -A`). `info/exclude` is local, so it does not change the vault's committed files or any other machine. **Alternative:** `.gitignore` (shared across clones, but adds a tracked change to the vault history, which independent mode exists to avoid), kept as an option.

### D5. Subtree pull needs a fully clean parent working tree (Git's rule, not ours)
Verified: `git subtree add` and `pull` fail with "working tree has modifications" when **any** file in the parent is modified, not just files under the prefix. Because the plugin must not stash or commit unrelated parent files (D2), the design is:

1. Before a subtree pull, run a whole-tree check (`git status --porcelain -z --untracked-files=no`) on the parent.
2. If it is not clean, block the action, list the dirty paths (with a count and the first few), and explain that these must be committed first, for example by an obsidian-git backup, and then offer a "Check again" button.
3. If the only dirty paths are under the subtree, offer to commit them first (D3).

This is stricter than REQ-6.0.4 (which names only the subtree path); the requirement still holds, and the stricter check is what Git itself enforces. `subtree push` does not rewrite the working tree and is expected to work on a dirty tree; the fixture tests confirm this, and if it also refuses, the same check applies. **Consequence for the user:** subtree mode on a vault that obsidian-git keeps dirty is awkward, which is one more reason independent mode is the default.

### D6. Plans: one model for setup and teardown, one executor
A `Plan` is data:

```ts
interface PlanStep {
  id: string;
  title: string;                 // "Exclude folder from the vault repository"
  target: "parent" | "nested" | "fs" | "registry" | "plugin";
  commands?: GitCommandSpec[];   // exactly what will be run, for display
  effects: string[];             // human-readable file/index changes
  destructive: boolean;
  run(ctx: PlanContext): Promise<StepResult>;
}
interface Plan { title: string; steps: PlanStep[]; preflight: PreflightCheck[]; requiresTypedConfirm: boolean; }
```

Planners are pure functions from `(FolderState, EnvState, UserChoices)` to a `Plan`, so tests can assert the exact command list for every mode and outcome without running Git. `planView.ts` renders the same data on the confirm screen (REQ-7.0.4, 8.0.3). `PlanExecutor` runs steps in order, records completed steps, and on a failure stops, restores nothing silently, and returns a report of "done / failed / not run" with the current state (REQ-7.0.5, 8.0.7). Every destructive step is preceded by an `Archive` step in the same plan (D8).

**Why:** the user must see all commands before anything happens, and failures must be explainable. **Alternative:** imperative wizard code (the plan screen and the actions would drift apart).

### D7. Setup plans per mode and source
| Mode / source | Steps (nested = in the folder's repo, parent = vault repo) |
|---|---|
| **Independent, new** | nested `git init`, optional initial commit, optional `remote add origin`; parent: add exclude line; if the parent tracks the folder: `rm -r --cached -- <path>` (index only, after confirm; files stay) |
| **Independent, existing local repo** | add exclude line (and the index-only removal if tracked) |
| **Independent, remote URL** | empty folder: `git clone <url> <folder>`; non-empty folder: nested `init`, `remote add`, `fetch`, `reset --mixed origin/<default>` so existing files show as changes and nothing is overwritten; then add exclude line. Default branch from `ls-remote --symref <url> HEAD` |
| **Submodule, new** | require a remote URL first (git needs one to register a submodule); nested `init`, initial commit, `remote add origin <url>`, optional first push; parent: `submodule add <url> <path>` (Git adopts the existing repository at the path), `submodule absorbgitdirs -- <path>`; offer parent commit scoped to `.gitmodules` and the path |
| **Submodule, existing local repo** | read `origin` URL (ask if missing), then as above |
| **Submodule, remote URL** | folder missing or empty: `submodule add <url> <path>`; non-empty: stop and offer independent or a different folder |
| **Subtree, new** | nested files already in the vault: `git add -- <path>`, scoped commit (D3), then record the remote and branch in the registry; first push by `subtree push` once the user confirms |
| **Subtree, existing local repo or remote URL** | clean-tree check (D5); archive and move the folder aside; `subtree add --prefix=<path> <url or archived repo path> <branch> [--squash]`; the archive keeps the original repository |

Preflight checks (REQ-7.0.3) are separate `PreflightCheck` objects shared by all planners: parent present (or offer `git init`), clean index for the target path, no lock or in-progress operation, `git` and `subtree` available, remote reachable (`ls-remote`, non-interactive, 15 s timeout), no path collision, no ignore rule hiding the folder (REQ-7.0.13).

### D8. Archive before anything is deleted
`Archive` copies the folder, including its repository, to a directory outside the vault. Default: `<home>/.git-subfolder-backups/<vault name>/<timestamp>-<folder>` (configurable), never inside the vault or repo root, so obsidian-git can never sweep it up. A submodule with absorbed git data is archived as a standalone repository: the working tree is copied, then the `.git` gitfile is replaced with a copy of the matching `.git/modules/<name>` directory with `core.worktree` removed. The manifest of what was archived is shown on completion. `PlanExecutor` refuses to run a step marked `destructive` unless an earlier step in the same plan archived the same path or the user explicitly declined archiving (REQ-8.0.9, acceptance 8.4, 7.6).

**Alternative:** `git bundle` (smaller, but would not preserve untracked and ignored files, which "keep as-is" must preserve).

### D9. Finish plans leave the folder as plain files
| Outcome | Independent | Submodule | Subtree |
|---|---|---|---|
| **Finish and keep the files** | archive the nested repo; remove the exclude line; delete the nested `.git` | archive as standalone; `submodule deinit -f -- <path>`; `rm --cached -- <path>` (gitlink out of the index only); remove the `.gitmodules` section (`git config -f .gitmodules --remove-section submodule.<name>`; delete the file if empty) and the `submodule.<name>` section in `.git/config`; delete `.git/modules/<name>`; delete the folder's `.git` gitfile | remove registry record only |
| **Finish and remove the folder** | archive; remove the exclude line; delete the folder | archive; the steps above, then delete the folder | archive; delete the folder; scoped `rm -r --cached -- <path>` (the history stays in the parent) |
| **Stop managing only** | registry entry removed | registry entry removed | registry entry removed |
| **Keep as independent** | n/a | archive as in "keep"; remove the gitlink and `.gitmodules` entry as above, keep the nested `.git` (copied back from `.git/modules` so it stands alone), add the exclude line | requires a nested repository to exist; offers to create one with `git init` and a remote, then adds the exclude line and removes the folder from the parent index |

After a "keep" outcome the parent index has no entry for the path and the folder has no `.git`, so the next whole-repository `add -A` records ordinary files (acceptance 8.1). No parent commit is made unless the user ticks the option (acceptance 8.7). Preflight warns about unpushed commits, uncommitted changes and stashes in the nested repository and offers push first (REQ-8.0.8).

### D10. Pull strategy
`pull` runs `git pull --no-rebase --no-edit` by default (a merge), with `ff-only` selectable in settings. Rebase is not offered because it leaves a persistent in-progress state the plugin would have to manage. Before pulling it checks the lock state (D12). On a conflicted merge it lists the conflicted files (`status --porcelain=v2`, `u` entries) and offers **Open file** and **Abort merge** (`git merge --abort`), and never resolves anything (REQ-4.0.8). Pushing sets the upstream when missing (`push -u origin <branch>` after the user confirms the remote and branch).

### D11. Runner details
- **Process:** `execFile(gitPath, args, { cwd, env, windowsHide: true, maxBuffer: 64 MiB, signal })`. Output is decoded as UTF-8. Arguments with `-c core.quotepath=false` where paths are printed.
- **Environment:** copy of `process.env` plus `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `LC_ALL=C`, `GIT_ASKPASS` left as the user has it (REQ-11.0.2), `GIT_OPTIONAL_LOCKS=0` for reads. `LC_ALL=C` keeps stderr in English for error classification.
- **Timeout and cancel:** default 60 s for reads and local writes, none for network and subtree operations (they show a Cancel button). Cancel kills the whole process tree: on POSIX spawn detached and `process.kill(-pid)`; on Windows `taskkill /pid <pid> /T /F`. Needed because `git subtree` is a shell script that spawns further Git processes.
- **Windows:** `git.exe` is found with the configured path, then `PATH`, then `Program Files\Git\cmd\git.exe`. Paths are passed as native strings, and Git gets forward-slash pathspecs.
- **Lazy loading:** `child_process`, `fs`, `os` and `path` are required inside functions after `Platform.isDesktopApp` is confirmed, so a mobile load cannot crash (REQ-1.0.8).
- **Serialization:** `RepoQueue` keys on the absolute git dir (`rev-parse --absolute-git-dir`), so the parent and each nested repository have separate queues, and a parent operation can wait for a nested one only when a plan says so. Reads for status also go through the queue at low priority and are dropped if a newer refresh is waiting.

### D12. Lock and in-progress checks
`LockCheck` runs before every write to a repository. It resolves paths with `git rev-parse --git-path <name>` (correct for worktrees and submodule gitfiles) and tests for `index.lock`, `MERGE_HEAD`, `rebase-merge`, `rebase-apply`, `CHERRY_PICK_HEAD` and `REVERT_HEAD`. If a lock exists, it waits 750 ms and checks once more; if it is still there, it stops with a message naming the file and never deletes it (REQ-9.0.4). Read-only polling uses `--no-optional-locks` and creates no lock (REQ-9.0.6).

### D13. Refresh and events
`FolderStore` holds one `FolderSnapshot` per managed folder and emits `change`. Triggers are `vault.on('create'|'modify'|'delete'|'rename')` filtered to paths under a managed folder, with a 750 ms debounce; the configured interval timer; an operation finishing; and manual refresh. Each refresh runs the classification and then the mode's status reads. Nothing is persisted. Changes that happen inside the folder's `.git` are only seen by the timer, as Obsidian does not index `.git`.

### D14. ObsidianGitProbe is read-only and optional
It checks `app.plugins.enabledPlugins.has('obsidian-git')` (an undocumented but long-stable object, accessed through a typed `unknown` cast and wrapped in try/catch) and reads `<configDir>/plugins/obsidian-git/data.json` through the vault adapter, parsing only `updateSubmodules`, `basePath` and `gitDir`. A failure to read means "unknown", never an error. Used for REQ-10.0.2 to 10.0.9 notices. It never writes to that file and never calls into that plugin.

### D15. Error classification
`GitError { kind, message, stderr, command }` where `kind` is derived from stderr patterns under `LC_ALL=C`: `NotARepo`, `Auth`, `RemoteUnreachable`, `NonFastForward`, `MergeConflict`, `DirtyTree`, `Locked`, `NoUpstream`, `SubtreeMissing`, `NothingToCommit`, `Unknown`. The UI shows a one-line explanation per kind with a "Show Git output" disclosure. The raw text passes through `redact()`: URL userinfo is removed and the home directory and vault absolute path are replaced with `~` and `<vault>` (REQ-11.0.6, 11.0.7).

### D16. Sync is the primary action, and incoming changes are visible before you pull
The expected daily loop is: an agent pushes to the remote, and the user pulls it into the folder. So the design optimises for that.

- **Sync** means *fetch, then pull what is incoming, then push what is outgoing*, in that order, for one folder. It is one button, one command, and one result line ("Pulled 3 commits (5 files). Pushed 1."). A pull that cannot fast-forward cleanly follows the pull strategy (D10); a conflict stops the sync before any push, so nothing half-merged is published. Where a folder has local uncommitted changes, Sync pulls only if Git can do so safely (merge strategy, or `ff-only` fails with an explanation) and never stashes.
- **Auto-fetch (read-only):** each managed folder runs `git fetch --prune` on a configurable interval (default 5 minutes; 0 turns it off) and on view open and window focus. Fetch changes no files in the vault, so it is safe with obsidian-git, and it keeps the **behind** count current without the user doing anything. When new commits appear on the remote, the status bar, the view header and the folder selector show "2 new from remote", and an optional Notice appears once per change. An option (off by default) pulls automatically when the folder has no local changes and the pull would fast-forward.
- **Incoming changes preview:** the view shows an "Incoming" section whenever behind > 0: the commits (author, subject, time) from `git log --format=... HEAD..@{upstream}` and the changed files from `git diff --name-status HEAD...@{upstream}`, each openable as a diff, so the user can read what the agent did before or after pulling. After a sync, "Changed by the pull" lists the files updated, with a button to open the last-modified one.
- **Submodule and subtree:** for a submodule, Sync pulls the submodule and then offers (or, by option, does) "Update parent pointer", staging only that path. Subtree Sync runs the D5 check first and explains if the parent must be committed, because Git requires it.
- **Everywhere:** a **Sync** button in the view's header (primary style, shows the behind/ahead counts, a spinner and a Cancel while running); commands "Sync active folder", "Sync all managed folders", "Fetch all", "Pull active folder" and "Push active folder", all bindable to hotkeys and all shown in the command palette; a right-click "Sync" on the managed folder in the file explorer; a status-bar item that shows the active folder's state and syncs on click; and a ribbon icon whose click opens the view and whose context menu has "Sync all". The active folder is the folder containing the currently open note, falling back to the last selected folder.
- **Sync all** runs the folders one after another (each in its own repository queue), summarises per folder, and continues past one folder's failure.

**Why:** the user said they will mostly be pulling agent changes while they work. Making the incoming state visible and the action a single press avoids terminal work. **Alternative:** manual pull/push only (more clicks for the main loop); automatic pull by default (surprising if the user is mid-edit on the same file, so it is opt-in).

## Data model

```mermaid
erDiagram
  PLUGIN_SETTINGS ||--o{ MANAGED_FOLDER : lists
  MANAGED_FOLDER ||--o| SUBTREE_RECORD : "has when subtree"
  MANAGED_FOLDER ||--o| EXCLUDE_RECORD : "has when independent"
  PLUGIN_SETTINGS {
    string gitPath
    number refreshSeconds
    string commitTemplate
    string pullStrategy
    bool confirmRisky
    bool statusBar
    string backupDir
    number autoFetchMinutes
    bool notifyOnIncoming
    bool autoPullWhenSafe
    bool autoUpdatePointer
    number schemaVersion
  }
  MANAGED_FOLDER {
    string id
    string path
    string mode
  }
  SUBTREE_RECORD {
    string remote
    string branch
    bool squash
  }
  EXCLUDE_RECORD {
    string file
    string line
  }
```
`path` is vault-relative with forward slashes. `mode` is a hint (`independent`, `submodule`, `subtree`) used for a folder that is momentarily unclassifiable; the displayed mode always comes from `classifyFolder`. `remote` in a `SUBTREE_RECORD` is stored without credentials; a URL that contains userinfo is refused at entry and the user is pointed to their credential helper. `schemaVersion` allows migration.

## Interfaces

```ts
// core/detect.ts
type FolderKind = "missing" | "plain" | "independent" | "submodule" | "subtree"
  | "exposed" | "broken-gitlink" | "tracked-and-nested" | "standalone-no-parent" | "not-applicable";
interface FolderState { kind: FolderKind; reasons: string[]; parent?: { root: string; offset: string };
  nested?: { gitDir: string; head?: string; initialized: boolean }; warnings: Warning[] }
detectEnvironment(): Promise<EnvState>;       // git version, subtree available, parent repo, obsidian-git info
classifyFolder(env: EnvState, folder: ManagedFolder): Promise<FolderState>;

// core/repo.ts  (operates on the folder's own repository or, for subtree, the parent scoped to the folder)
interface RepoService {
  status(): Promise<RepoStatus>;                // branch, tracking, ahead, behind, changes[], conflicts[]
  stage(files: string[]): Promise<void>;  unstage(files: string[]): Promise<void>;
  discard(files: string[]): Promise<void>;      // confirm in the UI before calling
  commit(message: string): Promise<CommitResult>;
  fetch(signal?): Promise<void>;  pull(signal?): Promise<PullResult>;  push(signal?): Promise<PushResult>;
  diff(file: string, staged: boolean): Promise<string>;
  branches(): Promise<Branch[]>;  switchBranch(name: string, create?: boolean): Promise<void>;
  abortMerge(): Promise<void>;
  incoming(): Promise<{ commits: CommitSummary[]; files: FileChange[] }>;   // HEAD..@{upstream}
  sync(signal?): Promise<SyncResult>;   // fetch, pull, push; stops before push on conflict
}

// core/submodule.ts
interface SubmoduleOps { pointerStatus(): Promise<{ recorded: string; head: string; dirtyPointer: boolean; initialized: boolean; detached: boolean }>;
  updateParentPointer(commit?: { message: string }): Promise<void>;   // stages (and optionally commits) only the path
  updateFromRemote(): Promise<void>;  initSync(): Promise<void>;  checkoutTrackedBranch(): Promise<void> }

// core/subtree.ts
interface SubtreeOps { pull(signal?): Promise<void>; push(signal?): Promise<void>; canRun(): Promise<{ ok: boolean; dirty: string[] }>; unpushedCount(): Promise<number | "unknown"> }

// core/plan.ts
planSetup(state: FolderState, choices: SetupChoices): Plan;
planFinish(state: FolderState, choice: FinishChoice): Plan;
executePlan(plan: Plan, hooks: { onStep(step, status): void; confirm(): Promise<boolean> }): Promise<PlanReport>;

// core/store.ts
class FolderStore { syncAll(): Promise<SyncResult[]>; snapshots: Map<string, FolderSnapshot>; refresh(id?: string): Promise<void>; on(evt: "change", cb): EventRef }
```

### User interface
The view is a single column in the sidebar (also usable in the main pane):

```
[ Folder selector v ]  [ mode badge ]  [ Sync  v2 ^1 ] [ refresh ] [ ... ]      <- "..." menu holds Finish, Branch, Remove from list
[ banner area: exposed warning / obsidian-git notices / dirty-parent notice ]
Branch main  tracking origin/main   ahead 2  behind 0
[ mode card: submodule pointer card OR subtree remote card OR (independent: none) ]
Incoming (3 commits from remote)  > commits and changed files, each opens a diff
Changes (4)    [stage all] [unstage all]
  [ ] M notes/plan.md      > diff
  [x] A notes/new.md
Commit message [ suggested text            ]  [ Commit ]
[ Pull ]  [ Push ]            (Sync is the primary button in the header)
```
- Empty state, wizard steps and plan screens use plain language, one question per step, a progress indicator, and Back/Next. The plan screen is a list of steps, each with an expandable "Commands" block.
- Colour is never the only signal: states have a text label and an icon from Obsidian's Lucide set. All buttons have `aria-label`, and the change list is keyboard-navigable with arrow keys and Space to stage.
- The ribbon icon (`git-branch`) opens or focuses the view. A right-click on a folder shows "Git Subfolder: set up" or "Open in Git Subfolder".

## Error handling & edge cases
| Situation | Design response |
|---|---|
| `git` missing (1.3) | Environment banner with link to settings, all actions disabled, no retries |
| `git subtree` missing (1.4) | Subtree choices disabled in the wizard, explanation shown, other modes work |
| Mobile | `isDesktopOnly` in the manifest; Node modules loaded lazily, so a stray load cannot throw |
| Vault root, `.obsidian`, nested-in-managed (2.4) | Rejected in `folderPicker` and again in `addFolder` |
| Folder deleted outside the plugin (2.0.5) | State `missing`, one-click remove from list |
| Exposed nested repository (9.6) | Banner with "Make independent"; the same banner covers a gitlink with no `.gitmodules` entry, and the fix is `rm --cached -- <path>` (index only) plus the exclude line (9.7) |
| Parent dirty during subtree pull (6.3) | D5 block with the file list |
| Subtree push rejected (6.4) | `NonFastForward` explanation: pull first |
| Index lock or in-progress merge (9.2) | D12: wait once, stop with a message, lock never deleted |
| Pull conflict (4.4) | D10: list, open, abort. No automatic resolution |
| Branch switch with conflicting changes (4.5) | `git switch` runs without `--force`; its refusal is shown as "Commit or discard your changes first" |
| No `user.name` or `user.email` (11.3) | Detected before commit by `git config --get`; message explains how to set it. The plugin never sets it |
| Credentials needed (11.2) | Non-interactive failure becomes `Auth` with guidance to configure the credential helper or SSH agent |
| Detached HEAD in a submodule (5.4) | Banner and a "Check out <tracked branch>" button |
| Submodule commit not pushed (5.3) | Push dialog warns and offers push of the submodule first |
| obsidian-git "update submodules" on (10.5) | Warning with what it will do and how to turn it off; read-only detection (D14) |
| Plan step fails (7.3, 8.7) | `PlanExecutor` stops, shows done / failed / not run, the Git error, and the archive location |
| Large vault performance (12.1) | All reads are scoped to the folder; whole-vault scans occur only for the `.gitmodules` discovery at load, which reads one file |
| Disable plugin (12.3) | `onunload` aborts running operations (process trees killed), clears timers and event refs, detaches views |

## Traceability
| Requirement | Satisfied by |
|---|---|
| REQ-1 | `detect.ts` (D1), `runner.ts` (D11), environment banner, manifest flag |
| REQ-2 | `settings.ts` registry, `folderPicker.ts`, load-time `.gitmodules` discovery in `detect.ts` |
| REQ-3 | `main.ts` (ribbon, commands, context menu), `view.ts`, `statusBar.ts` |
| REQ-4 | `repo.ts`, D3, D10, D13, UI section |
| REQ-5 | `submodule.ts`, error table rows |
| REQ-6 | `subtree.ts`, D5 |
| REQ-7 | `plans/setup.ts` (D6, D7), `wizard.ts`, `planView.ts` |
| REQ-8 | `plans/finish.ts` (D6, D8, D9), `archive.ts`, `wizard.ts` |
| REQ-9 | `guard.ts` (D2), `locks.ts` (D12), `queue.ts` (D11), `exclude.ts` (D4) |
| REQ-10 | `ogit.ts` (D14), D4, banner rules |
| REQ-11 | `settings.ts`, `errors.ts` and `log.ts` redaction (D15), commit identity check |
| REQ-12 | D11 (async, process tree), D13 (scoped refresh), accessibility rules in UI section, `onunload` |
| Proposed REQ-14 (sync, see D16) | `repo.ts` sync/incoming, `store.ts` auto-fetch and `syncAll`, `view.ts` header button and Incoming section, commands, status bar |
| REQ-13 | tech.md release workflow; version script; README and LICENSE (MIT) |

Every acceptance criterion maps to at least one of these components. The criteria that need the real thing rather than a unit test (1.5, 3.1 to 3.5, 12.4, 13.3) are covered in the in-app checks planned in `tasks.md` with the `obsidian-plugin-testing` skill.

## Visual design application
Requirements-First spec with no `design-system.md` or `art-bible.md`; this section does not apply. The UI follows Obsidian's own components and theme variables (REQ-3.5).
