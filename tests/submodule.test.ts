import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SubmoduleOps, UnpushedPointerError } from "../src/core/submodule";
import { NestedRepo } from "../src/core/repo";
import { ParentGuard } from "../src/git/guard";
import { RepoQueue } from "../src/git/queue";
import { Sandbox, git, makeRunner, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A vault with `Agent` registered as a submodule of a seeded remote. */
function withSubmodule(vaultSubdir?: string) {
  sb = new Sandbox();
  const remote = sb.remote();
  sb.seeded(remote);
  const { root, vault } = sb.parent({ vaultSubdir });
  const folder = vaultSubdir ? `${vaultSubdir}/Agent` : "Agent";
  git(root, "submodule", "add", "-q", remote, folder);
  git(root, "commit", "-q", "-m", "add submodule");
  const runner = makeRunner();
  const queue = new RepoQueue();
  const guard = new ParentGuard({ runner, queue, repoRoot: root, lockWaitMs: 20 });
  const dir = join(root, folder);
  const repo = new NestedRepo({ runner, queue, lockWaitMs: 20 }, dir);
  return { remote, root, vault, dir, folder, guard, repo, ops: new SubmoduleOps(guard, repo, folder), runner, queue };
}

/** Commits a change inside the submodule. */
function commitInside(dir: string, file = "n.md"): void {
  write(join(dir, file), `${Date.now()}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "work");
}

describe("pointer status and update (5.1)", () => {
  it("starts in sync, goes out of date after a nested commit, and the update stages exactly the path", async () => {
    const t = withSubmodule();
    expect((await t.ops.pointerStatus(true)).pointerOutOfDate).toBe(false);
    commitInside(t.dir);
    git(t.dir, "push", "-q");
    const s = await t.ops.pointerStatus(true);
    expect(s.pointerOutOfDate).toBe(true);
    expect(s.pointerStaged).toBe(false);

    write(join(t.root, "Other", "keep.md"), "o\n");
    git(t.root, "add", "Other/keep.md");
    await t.ops.updateParentPointer();
    expect(git(t.root, "diff", "--cached", "--name-only").split("\n").sort()).toEqual(["Agent", "Other/keep.md"]);
    expect((await t.ops.pointerStatus(true)).pointerStaged).toBe(true);
  });

  it("optionally commits just the pointer, leaving other staged files staged", async () => {
    const t = withSubmodule();
    commitInside(t.dir);
    git(t.dir, "push", "-q");
    write(join(t.root, "Other", "keep.md"), "o\n");
    git(t.root, "add", "Other/keep.md");
    await t.ops.updateParentPointer({ message: "chore: update agent pointer" });
    expect(git(t.root, "show", "--name-only", "--format=", "HEAD")).toBe("Agent");
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("Other/keep.md");
    expect((await t.ops.pointerStatus(true)).pointerOutOfDate).toBe(false);
  });

  it("works when the vault sits below the repository root", async () => {
    const t = withSubmodule("Vault");
    commitInside(t.dir);
    git(t.dir, "push", "-q");
    await t.ops.updateParentPointer({ message: "ptr" });
    expect(git(t.root, "show", "--name-only", "--format=", "HEAD")).toBe("Vault/Agent");
  });
});

describe("unpushed pointer warning (5.3)", () => {
  it("refuses to record a commit that exists only locally, unless allowed", async () => {
    const t = withSubmodule();
    commitInside(t.dir);
    expect((await t.ops.pointerStatus(true)).unpushed).toBe(true);
    await expect(t.ops.updateParentPointer()).rejects.toBeInstanceOf(UnpushedPointerError);
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("");
    await t.ops.updateParentPointer({ allowUnpushed: true });
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("Agent");
  });

  it("is fine once the submodule is pushed", async () => {
    const t = withSubmodule();
    commitInside(t.dir);
    await t.repo.push();
    expect((await t.ops.pointerStatus(true)).unpushed).toBe(false);
    await expect(t.ops.updateParentPointer()).resolves.toBeUndefined();
  });
});

describe("initialize / sync (5.2)", () => {
  it("populates an uninitialized submodule in a fresh clone, for that path only", async () => {
    const t = withSubmodule();
    const second = sb!.path("second");
    git(sb!.root, "clone", "-q", t.root, second);
    expect(existsSync(join(second, "Agent", "README.md"))).toBe(false);
    const guard = new ParentGuard({ runner: t.runner, queue: new RepoQueue(), repoRoot: second, lockWaitMs: 20 });
    const repo = new NestedRepo({ runner: t.runner, queue: new RepoQueue() }, join(second, "Agent"));
    const ops = new SubmoduleOps(guard, repo, "Agent");
    const before = await ops.pointerStatus(false);
    expect(before.initialized).toBe(false);
    expect(before.committed).toBeTruthy();
    await ops.initSync();
    expect(existsSync(join(second, "Agent", "README.md"))).toBe(true);
    expect((await ops.pointerStatus(true)).pointerOutOfDate).toBe(false);
  });
});

describe("update from remote and detached HEAD (5.4)", () => {
  it("fast-forwards to the remote's new commit and reports the pointer as out of date", async () => {
    const t = withSubmodule();
    const agent = sb!.clone(t.remote, "agent2");
    write(join(agent, "from-agent.md"), "x\n");
    git(agent, "add", "-A");
    git(agent, "commit", "-q", "-m", "agent");
    git(agent, "push", "-q");
    const r = await t.ops.updateFromRemote();
    expect(r.outcome).toBe("updated");
    expect((await t.ops.pointerStatus(true)).pointerOutOfDate).toBe(true);
  });

  it("flags a detached HEAD and leaves it by checking out the tracked branch", async () => {
    const t = withSubmodule();
    expect((await t.ops.pointerStatus(true)).detached).toBe(false);
    git(t.dir, "checkout", "-q", "--detach");
    expect((await t.ops.pointerStatus(true)).detached).toBe(true);
    expect(await t.ops.trackedBranch()).toBe("main");
    expect(await t.ops.checkoutTrackedBranch()).toBe("main");
    expect((await t.ops.pointerStatus(true)).detached).toBe(false);
    expect((await t.repo.status()).branch.head).toBe("main");
  });

  it("prefers a branch declared in .gitmodules", async () => {
    const t = withSubmodule();
    git(t.root, "config", "-f", ".gitmodules", "submodule.Agent.branch", "develop");
    expect(await t.ops.trackedBranch()).toBe("develop");
  });
});
