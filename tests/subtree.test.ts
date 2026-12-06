import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ParentScopedRepo, SubtreeOps } from "../src/core/subtree";
import { ParentGuard } from "../src/git/guard";
import { RepoQueue } from "../src/git/queue";
import { Sandbox, git, hasSubtree, makeRunner, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A vault with `Agent` added as a squashed subtree of a seeded remote. */
function withSubtree() {
  sb = new Sandbox();
  const remote = sb.remote();
  const agent = sb.seeded(remote, "agent", { "a.md": "base\n" });
  const { root } = sb.parent();
  git(root, "subtree", "add", "--prefix=Agent", remote, "main", "--squash", "-m", "add subtree");
  const guard = new ParentGuard({ runner: makeRunner(), queue: new RepoQueue(), repoRoot: root, lockWaitMs: 20 });
  const record = { remote, branch: "main", squash: true };
  return { remote, agent, root, guard, record, ops: new SubtreeOps(guard, "Agent", record), repo: new ParentScopedRepo(guard, root, "Agent") };
}

/** Commits a file in the agent clone and pushes it. */
function agentPush(agent: string, file: string, content: string): void {
  write(join(agent, file), content);
  git(agent, "add", "-A");
  git(agent, "commit", "-q", "-m", "agent work");
  git(agent, "push", "-q");
}

describe.skipIf(!hasSubtree)("subtree pull / push", () => {
  it("pull brings the agent's commit in and parent history shows a subtree merge (6.1)", async () => {
    const t = withSubtree();
    agentPush(t.agent, "from-agent.md", "hi\n");
    const r = await t.ops.pull();
    expect(r.outcome).toBe("updated");
    expect(existsSync(join(t.root, "Agent", "from-agent.md"))).toBe(true);
    expect(git(t.root, "log", "--format=%B", "-5")).toContain("git-subtree-dir: Agent");
    expect((await t.ops.pull()).outcome).toBe("up-to-date");
  });

  it("push publishes the folder's changes to the remote branch (6.2)", async () => {
    const t = withSubtree();
    writeFileSync(join(t.root, "Agent", "a.md"), "edited\n");
    await t.repo.stageAll();
    await t.repo.commit("edit a");
    await t.ops.push();
    expect(git(t.remote, "show", "main:a.md").replace(/\r/g, "")).toBe("edited");
  });

  it("push works while unrelated files elsewhere in the vault are modified", async () => {
    const t = withSubtree();
    writeFileSync(join(t.root, "Agent", "a.md"), "edited\n");
    await t.repo.stageAll();
    await t.repo.commit("edit a");
    writeFileSync(join(t.root, "Home.md"), "dirty elsewhere\n");
    await t.ops.push();
    expect(git(t.remote, "show", "main:a.md").replace(/\r/g, "")).toBe("edited");
  });

  it("pull is blocked, with the file list, while the vault repository has modified files (6.3)", async () => {
    const t = withSubtree();
    agentPush(t.agent, "x.md", "x\n");
    writeFileSync(join(t.root, "Home.md"), "dirty\n");
    writeFileSync(join(t.root, "Agent", "a.md"), "dirty too\n");
    const ready = await t.ops.pullReadiness();
    expect(ready).toEqual({ ok: false, underFolder: ["Agent/a.md"], outside: ["Home.md"] });
    await expect(t.ops.pull()).rejects.toThrow(/clean vault repository.*(Agent\/a\.md|Home\.md)/);
    expect(existsSync(join(t.root, "Agent", "x.md"))).toBe(false);
    git(t.root, "checkout", "--", "Home.md", "Agent/a.md");
    expect((await t.ops.pullReadiness()).ok).toBe(true);
  });

  it("a rejected push explains that a pull is needed first (6.4)", async () => {
    const t = withSubtree();
    agentPush(t.agent, "x.md", "x\n");
    writeFileSync(join(t.root, "Agent", "a.md"), "mine\n");
    await t.repo.stageAll();
    await t.repo.commit("mine");
    await expect(t.ops.push()).rejects.toMatchObject({ kind: "NonFastForward" });
  });

  it("reports a conflicting pull and can abort it", async () => {
    const t = withSubtree();
    agentPush(t.agent, "a.md", "agent version\n");
    writeFileSync(join(t.root, "Agent", "a.md"), "my version\n");
    await t.repo.stageAll();
    await t.repo.commit("mine");
    const r = await t.ops.pull();
    expect(r.outcome).toBe("conflict");
    expect(r.conflicts).toEqual(["Agent/a.md"]);
    await t.ops.abort();
    expect(readFileSync(join(t.root, "Agent", "a.md"), "utf8").replace(/\r/g, "")).toBe("my version\n");
  });

  it("tracks unpushed work and whether the remote moved (6.0.6)", async () => {
    const t = withSubtree();
    expect(await t.ops.unpushedCount()).toBe("unknown");
    expect(await t.ops.remoteHasMoved()).toBe("unknown");
    await t.ops.push();
    expect(await t.ops.unpushedCount()).toBe(0);
    expect(await t.ops.remoteHasMoved()).toBe(false);
    writeFileSync(join(t.root, "Agent", "a.md"), "more\n");
    await t.repo.stageAll();
    await t.repo.commit("more");
    expect(await t.ops.unpushedCount()).toBe(1);
    agentPush(t.agent, "y.md", "y\n");
    expect(await t.ops.remoteHasMoved()).toBe(true);
  });
});

describe.skipIf(!hasSubtree)("ParentScopedRepo keeps other staged files out (9.1)", () => {
  it("commits only the staged files under the folder", async () => {
    const t = withSubtree();
    write(join(t.root, "Other", "keep.md"), "o\n");
    git(t.root, "add", "Other/keep.md");
    write(join(t.root, "Agent", "n.md"), "n\n");
    await t.repo.stage(["Agent/n.md"]);
    const before = git(t.root, "ls-files", "-s", "Other/keep.md");
    await t.repo.commit("add n");
    expect(git(t.root, "show", "--name-only", "--format=", "HEAD")).toBe("Agent/n.md");
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("Other/keep.md");
    expect(git(t.root, "ls-files", "-s", "Other/keep.md")).toBe(before);
  });

  it("status covers only the folder; discard and diff work; empty message and nothing-staged are refused", async () => {
    const t = withSubtree();
    write(join(t.root, "Home.md"), "outside change\n");
    writeFileSync(join(t.root, "Agent", "a.md"), "changed\n");
    write(join(t.root, "Agent", "new.md"), "fresh\n");
    const s = await t.repo.status();
    expect(s.unstaged.map((c) => c.path)).toEqual(["Agent/a.md"]);
    expect(s.untracked.map((c) => c.path)).toEqual(["Agent/new.md"]);
    expect(await t.repo.diff("Agent/a.md")).toContain("+changed");
    expect(await t.repo.diff("Agent/new.md", { untracked: true })).toContain("+fresh");
    await expect(t.repo.commit("   ")).rejects.toThrow(/commit message/);
    await expect(t.repo.commit("x")).rejects.toMatchObject({ kind: "NothingToCommit" });
    await t.repo.discard([...s.unstaged, ...s.untracked]);
    expect(readFileSync(join(t.root, "Agent", "a.md"), "utf8").replace(/\r/g, "")).toBe("base\n");
    expect(existsSync(join(t.root, "Agent", "new.md"))).toBe(false);
    expect(readFileSync(join(t.root, "Home.md"), "utf8").replace(/\r/g, "")).toBe("outside change\n");
  });

  it("refuses paths outside the folder", async () => {
    const t = withSubtree();
    await expect(t.repo.stage(["Home.md"])).rejects.toMatchObject({ kind: "Blocked" });
    await expect(t.repo.discard([{ path: "Home.md", index: "?", worktree: "?", kind: "untracked", isSubmodule: false }])).rejects.toThrow(/outside the folder/);
  });
});
