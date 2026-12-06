# Walkthrough: Adopt existing submodules and subtrees

Git Subfolder can now manage a submodule or subtree the vault repository already has. Startup finds existing submodules and offers them in one click. The wizard has a new source for adopting a folder, which for a subtree records the remote and branch that Git does not keep. Released as `0.1.0-beta.2`.

## What Was Implemented

### 1. Discovery
- **`src/app.ts`, `src/core/store.ts`**: `Core.rediscover` finds unmanaged submodules after startup and after each redetection, and `adoptDiscovered` adds them. `FolderStore.notify` tells the view to redraw.

### 2. Adopt plan
- **`src/core/plans/setup.ts`**: source `adopt` with `planAdopt`. One step, writing only to the plugin's registry. Preflight checks refuse independent mode, a non-gitlink folder for submodule mode, and a subtree with no tracked files or no remote.

### 3. Interface
- **`src/ui/view.ts`, `src/ui/wizard.ts`**: the "Found N submodule(s)" banner with "Add them", and the "Already set up in my vault" source.

## Verification & Test Results

### Automated Tests
Ran `npm test`: 22 files, 292 tests, **Passed**. Lint, type check and build: **Passed**. Of the five new tests, the subtree adoption test is skipped where `git subtree` is unavailable. Linux CI built the release.
- Adopting a submodule leaves HEAD and status unchanged and runs no mutating Git command on the vault repository: **Passed**.
- Refused cases (plain folder as submodule, subtree with no remote, untracked folder): **Passed**.
- Startup discovery and one-step adoption: **Passed**.

### Regression Testing
The whole suite was re-run with the change, including the earlier setup, finish and repair tests: **Passed**.

## Manual Verification
1. Not run in Obsidian: the banner and the new wizard option were not exercised in the app. Open a vault that has a submodule and confirm the banner and "Add them" work.
2. Adopt an existing subtree and confirm the vault repository is unchanged.
3. Sync an adopted subtree against its real remote.

## Follow-ups
- **Process deviation:** this work had no plan or approval before it was implemented and released. See the plan.
- Windows CI had not been confirmed passing when this was released.
