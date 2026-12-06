---
status: approved
---

# Requirements Specification: Git Subfolder

## 1. Project Summary

Git Subfolder is a desktop-only Obsidian plugin for managing one or more vault folders that are versioned as their own Git repositories, nested inside the vault. Each managed folder is in one of three modes: **independent** (the parent repository does not record the folder at all, and the nested repository and its remote are the folder's only history and backup), **submodule** (the parent repository records a pointer to a commit), or **subtree** (the parent repository stores the files themselves, with a history link to the nested repository).

The motivating use case is working with AI agents on a separately versioned subset of a vault, typically through a private remote repository that agents can reach over the internet. The vault is itself usually a Git repository, backed up by the obsidian-git plugin with automatic `add -A` commits and pushes. The agent's work gets its own history and remote, and the vault's own history is kept free of that work unless the user chooses a pointer (submodule) or the files (subtree). Independent mode is the default because it suits this use case best.

The plugin must stay safe next to obsidian-git, whose automatic staging of the whole parent would otherwise turn an unregistered nested repository into a broken half-submodule in the user's backups.

The plugin provides its own small Git interface for the operations this workflow needs. It does not replace a general Git client, and it works whether or not the community plugin obsidian-git is installed.

Product decisions made before this spec: plugin name "Git Subfolder", manifest id `git-subfolder`, multiple managed folders per vault, desktop only, system `git` binary, distributed to beta testers through BRAT.

## 2. Requirements (EARS Format)

Requirements use the Easy Approach to Requirements Syntax (EARS):
- **Ubiquitous**: The system shall <response>.
- **Event-Driven**: When <trigger>, the system shall <response>.
- **State-Driven**: While <precondition>, the system shall <response>.
- **Unwanted Behavior**: If <unwanted condition>, then the system shall <response>.
- **Optional Feature**: Where <feature is enabled>, the system shall <response>.

### REQ-1: Environment and parent-repository detection

**User Story**: As a vault owner, I want the plugin to work out my vault's Git situation by itself, so that I am only offered options that make sense for it.

- **1.0.1 (Ubiquitous)**: The system shall run Git by invoking the system `git` executable, with arguments passed as an argument list and never through a shell string.
- **1.0.2 (Event-Driven)**: When the plugin loads, the system shall check that `git` is available and record its version, and shall check whether `git subtree` is available.
- **1.0.3 (Event-Driven)**: When the user opens the Git Subfolder view, the system shall classify the vault as one of: no parent repository, parent repository at the vault root, or parent repository above the vault root.
- **1.0.4 (Event-Driven)**: When the user selects a folder, the system shall classify it as one of: plain folder, independent nested repository (has its own `.git` and is excluded from the parent), submodule, subtree, exposed nested repository (has its own `.git`, is not registered as a submodule and is not excluded from the parent, so a whole-parent `git add -A` would stage it as a broken embedded repository), or not applicable (no parent repository and no own repository).
- **1.0.5 (State-Driven)**: While the vault has no parent repository, the system shall offer to initialize a parent repository, or to continue with the folder as a standalone repository only.
- **1.0.6 (Unwanted Behavior)**: If `git` is not found, then the system shall show an explanation and a way to set the executable path in settings, and shall disable Git actions.
- **1.0.7 (Unwanted Behavior)**: If `git subtree` is not available, then the system shall disable subtree actions only, and shall explain how to enable them.
- **1.0.8 (Unwanted Behavior)**: If the app is running on a platform where Node-based process execution is unavailable (mobile), then the system shall not load the plugin's Git features.

#### Acceptance Criteria
- **1.1**: In a vault with no `.git`, the view reports "no parent repository" and offers initialize-parent and standalone options.
- **1.2**: In a vault with a parent repository, a folder that is a registered submodule is reported as a submodule, a folder whose files are tracked by the parent and which has a recorded subtree split is reported as a subtree, a nested repository excluded from the parent is reported as independent, a nested repository neither registered nor excluded is reported as exposed, and an untouched folder is reported as a plain folder.
- **1.3**: With `git` unavailable, the view shows an error with a settings link and no Git action is runnable.
- **1.4**: With `git subtree` unavailable, subtree choices are disabled with an explanation while submodule actions still work.
- **1.5**: `manifest.json` has `isDesktopOnly: true`.

### REQ-2: Managed folder registry

**User Story**: As a vault owner, I want to list several folders the plugin manages, so that I can handle more than one nested repository in the same vault.

- **2.0.1 (Ubiquitous)**: The system shall store the set of managed folders, with each folder's vault-relative path and mode, in the plugin's settings data.
- **2.0.2 (Event-Driven)**: When the user adds a folder, the system shall let them pick any existing vault folder and shall detect its current state.
- **2.0.3 (Event-Driven)**: When the plugin loads, the system shall also discover submodules registered in the parent's `.gitmodules` that fall inside the vault and offer to add them.
- **2.0.4 (Event-Driven)**: When the user removes a folder from the registry, the system shall not alter any Git state and shall say so.
- **2.0.5 (Unwanted Behavior)**: If a registered folder no longer exists, then the system shall mark it as missing and offer to remove it from the registry.
- **2.0.6 (Unwanted Behavior)**: If a chosen folder is the vault root, is inside `.git`, or is inside `.obsidian`, then the system shall refuse it and explain why.
- **2.0.7 (Unwanted Behavior)**: If a chosen folder is nested inside another managed folder, then the system shall refuse it and explain why.

#### Acceptance Criteria
- **2.1**: Two folders can be registered and each shows its own status independently.
- **2.2**: Restarting Obsidian preserves the registry.
- **2.3**: Removing a folder from the registry leaves `git status` of the parent unchanged.
- **2.4**: The vault root, `.obsidian` and nested-in-managed folders are rejected with a message.

### REQ-3: Entry points and navigation

**User Story**: As a user, I want one obvious place to start, so that I can reach the plugin quickly and with little learning.

- **3.0.1 (Ubiquitous)**: The system shall add a ribbon icon that opens the Git Subfolder view.
- **3.0.2 (Ubiquitous)**: The system shall register command palette commands for opening the view, adding a folder, and for commit, pull, push, and refresh on the active folder.
- **3.0.3 (Ubiquitous)**: The system shall add a context-menu item on vault folders that opens setup for that folder (when plain) or the view for it (when managed).
- **3.0.4 (Ubiquitous)**: The system shall present the main interface as a view that can be docked in a sidebar, with a folder selector at the top when more than one folder is managed.
- **3.0.5 (State-Driven)**: While no folder is managed, the system shall show a short empty state that explains the plugin and offers a single "Add a folder" action.
- **3.0.6 (Optional Feature)**: Where the user enables it in settings, the system shall show a status-bar item summarizing the active folder's state (clean, ahead, behind, changed).

#### Acceptance Criteria
- **3.1**: Clicking the ribbon icon opens the view.
- **3.2**: Each command listed in 3.0.2 appears in the command palette and runs.
- **3.3**: Right-clicking a folder in the file explorer shows the context item.
- **3.4**: The empty state is shown with no managed folders and leads into the setup wizard.
- **3.5**: The view uses Obsidian theme variables and is usable in light and dark themes.

### REQ-4: Status and everyday Git operations

**User Story**: As a user, I want to see what changed in a managed folder and commit, pull and push it, so that I can version agent work without using a terminal.

- **4.0.1 (Ubiquitous)**: The system shall show, for the selected folder, its branch, tracking branch, ahead/behind counts, and a list of changed, staged, untracked and conflicted files.
- **4.0.2 (Event-Driven)**: When the user stages or unstages a file, selects all, or discards a change, the system shall apply it within the managed folder's repository only. Discard shall require confirmation.
- **4.0.3 (Event-Driven)**: When the user commits, the system shall require a non-empty message, shall offer a generated suggestion field they can edit, and shall commit the staged files.
- **4.0.4 (Event-Driven)**: When the user pulls or pushes, the system shall run it with progress feedback, and shall report success or the Git error text.
- **4.0.5 (Event-Driven)**: When the user selects a changed file, the system shall show its diff.
- **4.0.6 (Event-Driven)**: When files in the managed folder change in the vault, the system shall refresh the status after a short debounce.
- **4.0.7 (Event-Driven)**: When the user chooses to change branch, the system shall list local branches, allow switching and creating, and shall refuse to switch with uncommitted changes that would be overwritten.
- **4.0.8 (Unwanted Behavior)**: If a pull produces conflicts, then the system shall list the conflicted files, offer to open them, and offer to abort the merge, and shall not attempt automatic resolution.
- **4.0.9 (Unwanted Behavior)**: If a Git command fails, then the system shall show a readable message, with the full Git output available on request, and shall leave the repository unchanged by the plugin's own retry logic.
- **4.0.10 (Ubiquitous)**: The system shall never run a force push, a hard reset of the parent, or a history rewrite without an explicit, separately worded confirmation naming what will be lost.

#### Acceptance Criteria
- **4.1**: Editing a note in a managed folder shows it as changed within a few seconds.
- **4.2**: Stage, commit, push and pull on a folder backed by a local bare remote all succeed and match `git log` on the command line.
- **4.3**: Discarding a change asks for confirmation and restores the file.
- **4.4**: A conflicting pull lists the conflicted files and offers abort.
- **4.5**: Switching branches with a conflicting dirty tree is refused with an explanation.
- **4.6**: Commit with an empty message is blocked.

### REQ-5: Submodule workflow

**User Story**: As a user with a submodule, I want to keep the parent's pointer in step with the submodule, so that the vault's snapshots reference the right commit.

- **5.0.1 (Ubiquitous)**: The system shall show for a submodule whether the parent's recorded commit matches the submodule's HEAD, and whether the parent has an uncommitted pointer change.
- **5.0.2 (Event-Driven)**: When the user chooses "Update parent pointer", the system shall stage only the submodule path in the parent index, and optionally commit it in the parent with an editable message.
- **5.0.3 (Event-Driven)**: When the user chooses "Update from remote", the system shall fetch and fast-forward the submodule to its tracked branch and report that the parent pointer now needs updating.
- **5.0.4 (Event-Driven)**: When the user chooses "Initialize / sync", the system shall run `git submodule update --init` and `git submodule sync` for that path only.
- **5.0.5 (Event-Driven)**: When the user pushes a submodule whose parent pointer is ahead of what is on the remote, the system shall warn that the parent will reference a commit not yet pushed, and shall offer to push the submodule first.
- **5.0.6 (State-Driven)**: While a submodule is on a detached HEAD, the system shall say so and offer to check out its tracked branch before committing.

#### Acceptance Criteria
- **5.1**: After committing in a submodule, the view shows the parent pointer as out of date; "Update parent pointer" stages exactly the submodule path and nothing else.
- **5.2**: A fresh clone with an uninitialized submodule is shown as uninitialized, and "Initialize / sync" populates it.
- **5.3**: The unpushed-pointer warning appears when the submodule commit exists only locally.
- **5.4**: A detached HEAD is flagged with a one-click fix.

### REQ-6: Subtree workflow

**User Story**: As a user with a subtree, I want to pull upstream changes into the vault and push my changes back, so that the files stay in my vault's history while still syncing to their own repository.

- **6.0.1 (Ubiquitous)**: The system shall store, per subtree folder, the remote URL, remote branch, and whether history is squashed.
- **6.0.2 (Event-Driven)**: When the user chooses "Pull subtree", the system shall run `git subtree pull --prefix=<path>` with the stored remote, branch and squash setting, and report the result.
- **6.0.3 (Event-Driven)**: When the user chooses "Push subtree", the system shall run `git subtree push --prefix=<path>` with the stored remote and branch, and report the result.
- **6.0.4 (State-Driven)**: While the parent working tree has uncommitted changes under the subtree path, the system shall require them to be committed to the parent before a subtree pull or push, and shall explain why.
- **6.0.5 (Event-Driven)**: When the user commits in a subtree folder, the system shall commit into the parent repository, scoped to that path only.
- **6.0.6 (Ubiquitous)**: The system shall show, for a subtree, the count of parent commits touching the path that have not yet been pushed to the subtree remote when that can be determined cheaply, and otherwise shall say it is unknown.
- **6.0.7 (Unwanted Behavior)**: If a subtree push is rejected as non-fast-forward, then the system shall explain that a pull is needed first.

#### Acceptance Criteria
- **6.1**: Pull brings an upstream commit into the folder and the parent history shows a subtree merge or squash commit.
- **6.2**: Push publishes the folder's changes to the remote branch, verified against a local bare remote.
- **6.3**: Pull and push are blocked with an explanation while uncommitted changes exist under the path.
- **6.4**: A rejected push shows the pull-first explanation.

### REQ-7: Guided setup

**User Story**: As a user, I want a wizard that converts a folder into a submodule or subtree, with a new or existing repository, so that I do not have to know the Git commands.

- **7.0.1 (Event-Driven)**: When the user starts setup on a folder, the system shall first ask the goal: "Keep it separate from my vault's history" (independent, the default), "Keep a pointer in my vault" (submodule), or "Keep the files in my vault" (subtree), with a one-line explanation and tradeoff for each.
- **7.0.2 (Event-Driven)**: When the goal is chosen, the system shall ask whether to create a new repository or use an existing one (a local nested `.git`, or a remote URL), and shall adapt later steps to the answer.
- **7.0.3 (Ubiquitous)**: The system shall run preflight checks before any change: parent repository present (or offer to initialize), parent working tree clean for the target path, no index lock, `git` and subtree availability, remote reachable when a URL is given, and no path collision.
- **7.0.4 (Ubiquitous)**: The system shall show a plan listing every Git command to be run and every file it will add, change or move, and shall require a confirm before executing.
- **7.0.5 (Event-Driven)**: When the plan is confirmed, the system shall execute the steps in order, show progress, and on failure stop, report the failing step, and show what has been changed so far.
- **7.0.6 (Ubiquitous)**: The system shall create a backup (a copy of the folder and a note of the parent `HEAD`) before any step that moves or deletes folder contents, and shall tell the user where it is.
- **7.0.7 (Event-Driven)**: When setting up a submodule from a folder with existing files and no repository, the system shall initialize a repository in it, make an initial commit, and register it as a submodule without losing files.
- **7.0.8 (Event-Driven)**: When setting up a submodule from an existing local nested repository, the system shall register it at its current path using its current state, adding its remote URL to `.gitmodules`.
- **7.0.9 (Event-Driven)**: When setting up a submodule from a remote URL and the folder is empty or missing, the system shall add the submodule by cloning it.
- **7.0.10 (Event-Driven)**: When setting up a subtree, the system shall add the folder's files to the parent, using `git subtree add` for a remote URL, or for a new repository shall add the files with a commit and offer to create the remote link and first push.
- **7.0.11 (Event-Driven)**: When setup finishes, the system shall register the folder in the registry, offer to commit the parent-side changes (`.gitmodules` and the path pointer, or the subtree files), and show a summary.
- **7.0.12 (Unwanted Behavior)**: If the target path already contains files and the chosen route would overwrite them, then the system shall stop and offer a safe alternative rather than overwrite.
- **7.0.14 (Event-Driven)**: When setting up independent mode, the system shall use the folder's own repository (initializing one, using an existing one, or cloning a remote URL into an empty folder), shall make no commit in the parent, shall add the exclusion described in 9.0.11, and if the folder is already tracked by the parent shall explain that existing parent history keeps the earlier files and offer to remove the folder from the parent's index only, with the files left on disk.
- **7.0.13 (Optional Feature)**: Where the parent has `.gitignore` rules that match the folder, the system shall detect them and offer to adjust them, showing the exact change.

#### Acceptance Criteria
- **7.1**: Every one of the nine combinations (independent, submodule, subtree) × (new repo, existing local repo, remote URL) completes on test fixtures with a result `git status` agrees with, and no file is lost.
- **7.2**: The plan screen lists all commands before anything runs, and cancelling at that screen changes nothing.
- **7.3**: A failure injected at step N stops there, and the summary names the step and the state.
- **7.4**: Setup on a vault with no parent repository offers to initialize one, and works after that.
- **7.5**: A folder matched by `.gitignore` is flagged and the offered fix is shown before being applied.
- **7.6**: A backup copy exists before any move or delete step.
- **7.7**: Independent setup creates no parent commit, leaves other staged parent files untouched, and a folder tracked by the parent is removed from the parent index only after confirmation, with its files still on disk.

### REQ-8: Guided teardown

**User Story**: As a user, I want to undo the setup safely, so that I can stop managing a folder, or convert it to ordinary vault files, without damaging history.

- **8.0.1 (Event-Driven)**: When the user starts teardown on a folder in any mode, the system shall offer two headline outcomes, "Finish and keep the files" and "Finish and remove the folder", plus the secondary choices "Stop managing only" (registry only) and, for submodule or subtree, "Keep files and keep its own repository, excluded from the parent" (becomes independent).
- **8.0.2 (Ubiquitous)**: The system shall run preflight checks and shall warn about unpushed commits, uncommitted changes, and stashes inside the nested repository, and shall offer to push or commit first.
- **8.0.3 (Ubiquitous)**: The system shall show a plan of every command and file effect before executing, and shall require a typed or explicit confirmation for any option that removes files.
- **8.0.4 (Event-Driven)**: When finishing a submodule and keeping the files, the system shall deinitialize the submodule, remove its `.gitmodules` entry, remove the pointer from the parent index while leaving the files on disk, and remove the nested `.git` and the matching `.git/modules` data, with the nested repository's own history moved into the offered archive first.
- **8.0.5 (Event-Driven)**: When finishing a subtree and keeping the files, the system shall leave the files and parent history as they are and remove only the plugin's stored subtree metadata. When finishing an independent folder and keeping the files, the system shall remove the exclusion line and the nested `.git` (after archiving), leaving the files untracked.
- **8.0.6 (Ubiquitous)**: The system shall create a backup before any step that deletes data, as in 7.0.6.
- **8.0.7 (Unwanted Behavior)**: If a step fails, then the system shall stop, report the step and the current state, and shall not continue to later destructive steps.
- **8.0.8 (Unwanted Behavior)**: If the folder's repository has unpushed commits or uncommitted changes when finishing, then the system shall offer to commit and push to the remote first, and shall proceed without pushing only after the user confirms they accept losing that history from the vault.
- **8.0.9 (Ubiquitous)**: The system shall never delete a nested `.git` directory or `.git/modules` data until the archive step has completed or the user has declined it.
- **8.0.10 (Event-Driven)**: When the user chooses "Finish and keep the files", the system shall leave the folder in the vault as ordinary files with no nested `.git`, no `.gitmodules` entry, no parent exclusion for it, and no gitlink in the parent index, so that the parent's next whole-repository `git add -A` records the files as plain additions. The system shall make no commit in the parent unless the user ticks an option to do so, and shall say that obsidian-git's next backup will record the files in the vault's history, which includes the agent's work.
- **8.0.11 (Event-Driven)**: When the user chooses "Finish and remove the folder", the system shall delete the folder from the vault and remove every trace in the parent (submodule entry, index entry, `.git/modules` data, exclusion line, subtree metadata), after offering to archive a copy of the folder and its repository outside the vault, and after a typed confirmation.

#### Acceptance Criteria
- **8.1**: For each of the three modes, "Finish and keep the files" leaves every working file, no nested `.git`, no `.gitmodules` entry, no exclusion line and no gitlink, and a following `git add -A && git commit` in the parent records the files as ordinary files with no warning.
- **8.2**: Finishing a subtree and keeping the files leaves the files and parent history untouched.
- **8.3**: Removing a folder with unpushed commits shows a warning and requires explicit confirmation.
- **8.4**: A backup exists before any delete step.
- **8.5**: After teardown, `git submodule status` and `git fsck` report no dangling state for that path.
- **8.6**: "Finish and remove the folder" in each mode leaves no folder, no index entry, no `.gitmodules` or `.git/modules` remnant, no exclusion line, and a restorable archive when archiving was accepted.
- **8.7**: Neither finish option creates a parent commit unless the commit option was ticked.

### REQ-9: Parent-repository safety and conflict avoidance

**User Story**: As a user whose vault is already versioned, I want the plugin to stay out of my parent repository's way, so that my existing backups and tools keep working.

- **9.0.1 (Ubiquitous)**: The system shall scope every parent-repository command to the managed path using pathspecs, and shall never run an unscoped `add -A`, `commit -a`, `reset`, `checkout .`, `clean`, or `stash` against the parent.
- **9.0.2 (Ubiquitous)**: The system shall never alter the parent's staged changes outside the managed path.
- **9.0.3 (Ubiquitous)**: The system shall not rewrite, amend or rebase any parent commit it did not create in the current operation.
- **9.0.4 (Event-Driven)**: Before any command that writes to a repository, the system shall check for `index.lock` and for in-progress merge, rebase, cherry-pick or revert states in that repository, and if found shall wait briefly, retry once, and then stop with an explanation rather than delete the lock.
- **9.0.5 (Ubiquitous)**: The system shall serialize its own Git commands per repository so that two of them never run at once.
- **9.0.6 (Ubiquitous)**: The system shall use `--no-optional-locks` for read-only status checks so that polling never blocks other tools.
- **9.0.7 (Ubiquitous)**: The system shall not modify global or system Git configuration, and shall write repository-local configuration only where a requirement in this document says it will.
- **9.0.8 (Ubiquitous)**: The system shall not install Git hooks.
- **9.0.9 (Unwanted Behavior)**: If a nested repository's `.git` would be absorbed or conflict with the parent's tracking of the folder, then the system shall explain it and stop rather than guess.
- **9.0.10 (State-Driven)**: While a folder is an exposed nested repository (see 1.0.4), the system shall show a prominent warning that the parent's next whole-repository add will record a broken embedded repository, and shall offer a one-click fix to make it independent, and shall also detect and offer to repair a gitlink already staged or committed in the parent without a matching `.gitmodules` entry.
- **9.0.11 (Ubiquitous)**: The system shall make a folder independent by adding it to the parent's `.git/info/exclude` by default, with an option to use the parent's `.gitignore` instead, and shall show the exact change before applying it and shall never touch other lines in either file.

#### Acceptance Criteria
- **9.1**: With unrelated files staged in the parent, a plugin operation leaves those files staged, byte for byte, with the same index entries.
- **9.2**: With an `index.lock` present, an operation stops with a message and the lock file is untouched.
- **9.3**: A scripted run of the plugin's operations produces no `git add -A`, `commit -a`, `reset`, `clean` or `stash` on the parent (verified from a command log).
- **9.4**: Status polling does not create `index.lock`.
- **9.5**: Global git config is identical before and after a full test run.
- **9.6**: With a nested repository present and not excluded, the view shows the exposed warning; after the one-click fix, a whole-parent `git add -A` leaves the folder out of the index.
- **9.7**: With a gitlink staged in the parent index and no `.gitmodules` entry, the view offers a repair, and after it the index has no entry for the path while the nested repository is untouched.
- **9.8**: Making a folder independent adds exactly one line to `.git/info/exclude`, showing it first, and removing it deletes exactly that line.

### REQ-10: Coexistence with obsidian-git

**User Story**: As a user who may or may not run obsidian-git, I want both to work together, so that auto-commits and auto-pulls do not corrupt my managed folders.

- **10.0.1 (Ubiquitous)**: The system shall not require obsidian-git, and shall never import or call into it.
- **10.0.2 (Event-Driven)**: When the plugin loads, the system shall detect whether obsidian-git is installed and enabled, and shall note it in the view's diagnostics.
- **10.0.3 (State-Driven)**: While obsidian-git is enabled and the folder is a submodule, the system shall explain that obsidian-git commits the parent's pointer only, and that nested commits are made here.
- **10.0.4 (State-Driven)**: While obsidian-git is enabled and the folder is a subtree, the system shall explain that obsidian-git will commit the folder's files as part of the parent, which is expected.
- **10.0.5 (Ubiquitous)**: The system shall tolerate concurrent activity from obsidian-git by following REQ-9's lock and in-progress-operation checks.
- **10.0.6 (Ubiquitous)**: The system shall treat independent mode (9.0.11) as the supported way to keep obsidian-git's automatic `add -A` away from a managed folder.
- **10.0.7 (State-Driven)**: While obsidian-git is enabled with its "update submodules" option on and any managed folder is a submodule or independent nested repository, the system shall warn that obsidian-git will automatically add, commit with its own message, and push inside that repository on every backup, and shall explain how to turn the option off. The system shall detect this by reading obsidian-git's saved settings read-only and shall not change them.
- **10.0.8 (State-Driven)**: While obsidian-git is enabled and a managed folder is a submodule, the system shall explain that pulling the parent moves the recorded pointer but does not update the submodule's files until "Initialize / sync" or "Update from remote" is run here.
- **10.0.9 (Unwanted Behavior)**: If obsidian-git is configured with a custom Git directory or a base path that this plugin cannot resolve to the same parent repository, then the system shall say that parent detection may differ from obsidian-git's and show which repository it used.

#### Acceptance Criteria
- **10.1**: With obsidian-git absent, every feature works.
- **10.2**: With obsidian-git present, the diagnostics line reports it, and the guidance text matches the folder's mode.
- **10.3**: An obsidian-git style `git add -A && git commit` in the parent running while the plugin is idle does not break the plugin's state detection.
- **10.4**: Making a folder independent and reversing it adds and removes exactly one line, and nothing else, in `.git/info/exclude`.
- **10.5**: With obsidian-git's "update submodules" setting on in a fixture settings file, the warning appears; with it off or obsidian-git absent, it does not.
- **10.6**: After an obsidian-git style `git add -A && git commit` in the parent with an independent folder present, the parent's commit contains no entry for the folder, and the nested repository's history is unchanged.

### REQ-11: Settings, identity, authentication and privacy

**User Story**: As a user, I want the plugin to behave predictably with my credentials and identity, so that nothing leaks and nothing surprises me.

- **11.0.1 (Ubiquitous)**: The system shall provide settings for: the `git` executable path, status refresh interval, default commit-message template, confirmation behavior for risky actions, optional status-bar item, and the obsidian-git exclude option.
- **11.0.2 (Ubiquitous)**: The system shall use whatever Git credential helper and SSH agent the user already has configured, and shall never store passwords, tokens or keys itself.
- **11.0.3 (Unwanted Behavior)**: If a Git command would block waiting for an interactive credential prompt, then the system shall run it non-interactively, and on failure shall explain that credentials need to be set up in the user's Git configuration.
- **11.0.4 (Event-Driven)**: When committing, the system shall use the repository's configured `user.name` and `user.email`, and if either is missing shall explain how to set it rather than inventing one.
- **11.0.5 (Ubiquitous)**: The system shall not send data to any network service other than the Git remotes the user configures, and shall collect no telemetry.
- **11.0.6 (Ubiquitous)**: The system shall not write absolute local paths, usernames or remote URLs containing credentials into notes, logs shown to the user, or exported diagnostics.
- **11.0.7 (Event-Driven)**: When the user copies diagnostics, the system shall include versions and mode information with paths made vault-relative and URL credentials removed.

#### Acceptance Criteria
- **11.1**: Every setting in 11.0.1 exists and takes effect without restart.
- **11.2**: A remote requiring credentials that are not configured fails with the explanation and does not hang.
- **11.3**: A repository without `user.email` produces the explanation on commit.
- **11.4**: Copied diagnostics contain no absolute path and no URL userinfo.

### REQ-12: Quality, performance and compatibility

**User Story**: As a user, I want the plugin to feel fast and reliable, so that it does not slow my vault or surprise me.

- **12.0.1 (Ubiquitous)**: The system shall run all Git commands asynchronously so that the Obsidian interface never blocks.
- **12.0.2 (Ubiquitous)**: The system shall refresh status in a bounded time on a vault with a few thousand files in the parent, using scoped commands rather than whole-vault scans.
- **12.0.3 (Ubiquitous)**: The system shall work on Windows, macOS and Linux, including paths with spaces and non-ASCII characters.
- **12.0.4 (Ubiquitous)**: The system shall be keyboard-operable, label controls for screen readers, and not rely on colour alone to convey state.
- **12.0.5 (Ubiquitous)**: The system shall clean up its views, timers, listeners and child processes on unload.
- **12.0.6 (Ubiquitous)**: The system shall declare a minimum supported Obsidian version in `manifest.json` and shall be tested against it and the current release.

#### Acceptance Criteria
- **12.1**: Status refresh does not freeze the editor on a vault of a few thousand files.
- **12.2**: The fixture suite passes on a path containing spaces and a non-ASCII character, on Windows at minimum, with Linux in CI.
- **12.3**: Disabling the plugin leaves no running `git` processes and no intervals.
- **12.4**: Every interactive control has an accessible name and can be reached by keyboard.

### REQ-13: Distribution and BRAT beta release

**User Story**: As the author, I want an installable beta release, so that I can test the plugin through BRAT.

- **13.0.1 (Ubiquitous)**: The system shall ship as `main.js`, `manifest.json` and `styles.css`, with `manifest.json` carrying a unique id `git-subfolder`, a semantic version, `minAppVersion`, and `isDesktopOnly: true`.
- **13.0.2 (Ubiquitous)**: The repository shall provide a build script that produces the three release files from source, and a `versions.json` mapping plugin versions to minimum app versions.
- **13.0.3 (Event-Driven)**: When a release is cut, the release process shall create a GitHub release whose tag exactly equals the `manifest.json` version, with no leading `v`, and shall attach the three files as release assets.
- **13.0.4 (Ubiquitous)**: The release shall be marked as a prerelease while the plugin is in beta, and its version shall carry a prerelease suffix.
- **13.0.5 (Ubiquitous)**: The repository shall contain a README describing install through BRAT, usage, requirements, and known limits, and a LICENSE file.
- **13.0.6 (Event-Driven)**: Before the release is created, the release process shall verify the full test suite passes, that the tag, `manifest.json` and `package.json` versions agree, and that the outgoing diff and commit messages contain no private details defined in the user's privacy rules.
- **13.0.7 (Unwanted Behavior)**: If the repository is private, then the system shall tell the user that BRAT needs a GitHub token to install from it, and shall not change the repository's visibility.

#### Acceptance Criteria
- **13.1**: The built `manifest.json` validates: id, name, version, minAppVersion, description, author, `isDesktopOnly`.
- **13.2**: The GitHub release exists with the matching tag and exactly the three assets, marked prerelease.
- **13.3**: Downloading the release assets into a clean test vault's `.obsidian/plugins/git-subfolder/` loads and enables the plugin with no console errors.
- **13.4**: The release's tag, `manifest.json` version and `package.json` version are identical.
- **13.5**: A search of the outgoing history finds no absolute local path, non-noreply email or credentials.

### REQ-14: Sync and incoming changes

**User Story**: As a user whose agents push to a remote, I want to see what arrived and pull it with one action, so that I can keep working alongside the agent without using a terminal.

- **14.0.1 (Ubiquitous)**: The system shall provide a Sync action for a managed folder that fetches, pulls any incoming commits, and then pushes any outgoing commits, and shall report one summary line (commits and files pulled, commits pushed).
- **14.0.2 (Ubiquitous)**: The system shall provide the Sync action as a primary button in the view header showing the folder's behind and ahead counts, and as commands "Sync active folder", "Sync all managed folders", "Fetch all", "Pull active folder" and "Push active folder", each assignable to a hotkey.
- **14.0.3 (Ubiquitous)**: The system shall offer Sync from the folder's context menu in the file explorer, from the status-bar item, and from the ribbon icon's context menu as "Sync all".
- **14.0.4 (Unwanted Behavior)**: If a sync's pull leaves conflicts or cannot complete, then the system shall stop before pushing, shall report the state, and shall not stash, reset or resolve anything.
- **14.0.5 (State-Driven)**: While auto-fetch is enabled, the system shall run a read-only `git fetch --prune` for each managed folder at the configured interval (default 5 minutes, 0 turns it off), on opening the view, and on the Obsidian window regaining focus.
- **14.0.6 (Event-Driven)**: When a fetch finds new remote commits, the system shall show the count in the view, the folder selector and the status bar, and shall show a notice once per change when notifications are enabled.
- **14.0.7 (State-Driven)**: While a folder is behind its upstream, the system shall list the incoming commits (author, subject, time) and the files they change, and shall let the user open the diff of each file.
- **14.0.8 (Event-Driven)**: When a pull completes, the system shall list the files it changed and offer to open them.
- **14.0.9 (Optional Feature)**: Where "pull automatically when safe" is enabled, the system shall pull after a fetch only when the folder has no local changes and the pull is a fast-forward.
- **14.0.10 (Event-Driven)**: When Sync runs on a submodule, the system shall afterwards offer, or where enabled in settings perform, the update of the parent pointer scoped to that path only.
- **14.0.11 (Event-Driven)**: When Sync all runs, the system shall process folders one after another, continue after a folder fails, and show a per-folder result.
- **14.0.12 (Event-Driven)**: When a sync is running, the system shall show progress and a Cancel control that stops the Git process and its child processes.

#### Acceptance Criteria
- **14.1**: With a commit pushed to the remote by another clone, one Sync press brings it into the folder and shows "Pulled 1 commit".
- **14.2**: With local commits and no remote changes, Sync pushes them and reports the count.
- **14.3**: A conflicting pull stops Sync before any push, lists the conflicts, and `git log @{upstream}` on the remote is unchanged.
- **14.4**: With auto-fetch on, a remote commit is shown as "1 new from remote" within one interval, and no file in the working tree changed.
- **14.5**: The Incoming section lists the commit and its changed files, and opening a file shows its diff.
- **14.6**: Each command in 14.0.2 appears in the command palette and runs; the context-menu, status-bar and ribbon-menu entries run Sync.
- **14.7**: With "pull automatically when safe" on, a dirty folder is not pulled and a clean fast-forward folder is.
- **14.8**: Sync all with one failing folder still syncs the others and reports both results.
- **14.9**: Cancel during a long sync leaves no running `git` process.


## 3. Open questions for review

Decisions already made with the user: a parent above the vault root is supported; independent is the wizard default (it suits agents working through a private remote while obsidian-git backs up the vault); subtrees are squashed by default; the first release is a prerelease versioned `0.1.0-beta.1`; the license is MIT.
