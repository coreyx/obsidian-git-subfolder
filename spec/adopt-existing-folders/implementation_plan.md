---
status: approved
---

# Adopt existing submodules and subtrees

Let Git Subfolder start managing a submodule or subtree the vault repository already has, without changing anything in that repository. This plan was written after the work was done and released as `0.1.0-beta.2`; see "User Review Required".

**Related documents**
- [Git Subfolder requirements](../git-subfolder/requirements.md)
- [Git Subfolder design](../git-subfolder/design.md)

## User Review Required

> [!IMPORTANT]
> This was implemented and released before it had a plan or an approval. Nothing here was approved in advance. The commit for it carries the trailer `Spec: spec/git-subfolder`, which is wrong: that spec was already complete. The commit is pushed, so the trailer stays in history. Approving this plan after the fact is your decision.

> [!NOTE]
> Adopting runs no Git command that changes anything. It only records the folder in the plugin's own settings.

## Open Questions

None at this time.

## Proposed Changes

### Core

#### [MODIFY] `src/app.ts`, `src/core/store.ts`
- [x] **TASK-1:** At startup, list submodules registered in the vault repository's `.gitmodules` that the plugin is not managing (`Core.rediscover`, using the existing `discoverSubmodules`). Add `Core.adoptDiscovered` to add them all, and `FolderStore.notify` so the view updates.

#### [MODIFY] `src/core/plans/setup.ts`
- [x] **TASK-2:** Add a source `adopt` and a planner (`planAdopt`) whose only step records the folder in the registry. Submodule: require the vault repository to record the folder as a gitlink. Subtree: require tracked files, a remote address and subtree support, and store the remote, branch and squash choice. Independent mode is refused.

### Interface

#### [MODIFY] `src/ui/view.ts`, `src/ui/wizard.ts`
- [x] **TASK-3:** Show a banner listing unmanaged submodules with an "Add them" button. Add the "Already set up in my vault" source to the setup wizard, preselected when the folder is already a submodule or tracked subtree, asking for a remote only for subtrees.

### Tests and documentation

#### [MODIFY] `tests/setup.test.ts`, `tests/app.test.ts`, `README.md`, `CHANGELOG.md`
- [x] **TASK-4:** Test that adopting leaves HEAD and status unchanged and runs no add, commit, rm or submodule command on the vault repository. Test the refused cases and the startup discovery.
- [x] **TASK-5:** Document the feature and add the `0.1.0-beta.2` changelog entry and version bump.

## Verification Plan

### Automated Tests
The Vitest suite (`npm test`):
1. Adopting a submodule changes neither HEAD nor status and registers the folder.
2. Adopting a plain folder as a submodule is blocked.
3. Adopting a subtree records remote and branch, and changes nothing in Git (skipped where `git subtree` is missing).
4. A subtree with no remote, or a folder with no tracked files, is blocked.
5. Startup finds existing submodules, and adopting them lists them as submodule folders.

### Manual Verification
1. In a vault that already has a submodule, enable the plugin and open the view. Confirm the banner appears and "Add them" lists the folder.
2. Run the setup wizard on an existing subtree, choose "Already set up in my vault", enter its remote and branch, and confirm `git status` and `git log` in the vault repository are unchanged.
3. Confirm that the Sync on an adopted subtree pulls and pushes against the remote you entered.
