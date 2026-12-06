import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertAllowedOnParent, ParentGuard } from "../src/git/guard";
import { findBusyMarkers, assertWritable } from "../src/git/locks";
import { RepoQueue } from "../src/git/queue";
import { GitRunner } from "../src/git/runner";
import { CommandLog } from "../src/git/log";
import { AWKWARD_NAME, Sandbox, git, isolatedEnv, makeRunner, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

const scope = { folder: "Agent" };
const blocked = (args: string[], s = scope) => () => assertAllowedOnParent(args, s);

describe("deny list (assertAllowedOnParent)", () => {
  it.each([
    [["add", "-A"]],
    [["add", "--all"]],
    [["add", "."]],
    [["add", "--", "."]],
    [["add", "--", "Other/file.md"]],
    [["add", "-u", "--", "Agent"]],
    [["commit", "-a", "-m", "x"]],
    [["commit", "-m", "x"]],
    [["commit", "-m", "x", "--only", "--", "Other/a.md"]],
    [["commit", "--amend", "--only", "--", "Agent/a.md"]],
    [["reset", "--hard"]],
    [["reset", "--", "Agent"]],
    [["clean", "-fd"]],
    [["stash"]],
    [["checkout", "."]],
    [["restore", "."]],
    [["rebase", "main"]],
    [["merge", "x"]],
    [["merge", "--abort", "x"]],
    [["pull"]],
    [["rm", "-r", "--cached", "--", "Other"]],
    [["submodule", "deinit", "--all"]],
    [["submodule", "update", "--init"]],
    [["subtree", "pull", "--prefix=Other"]],
    [["frobnicate"]],
  ])("blocks %j", (args) => {
    expect(blocked(args)).toThrow(/Blocked/);
  });

  it.each([
    [["status", "--porcelain"]],
    [["add", "--", "Agent/a.md"]],
    [["add", "--", "Agent"]],
    [["restore", "--staged", "--", "Agent/a.md"]],
    [["commit", "-m", "x", "--only", "--pathspec-from-file=-", "--pathspec-file-nul"]],
    [["rm", "-r", "--cached", "--", "Agent"]],
    [["submodule", "deinit", "-f", "--", "Agent"]],
    [["submodule", "add", "https://example.com/r.git", "Agent"]],
    [["subtree", "pull", "--prefix=Agent", "https://example.com/r.git", "main"]],
    [["-c", "core.quotepath=false", "ls-files", "-s"]],
    [["merge", "--abort"]],
  ])("allows %j", (args) => {
    expect(blocked(args)).not.toThrow();
  });

  it("allows declared extra paths such as .gitmodules", () => {
    expect(() => assertAllowedOnParent(["add", "--", ".gitmodules", "Agent"], { folder: "Agent", extra: [".gitmodules"] })).not.toThrow();
  });
});

describe("ParentGuard", () => {
  function setup(opts: { vaultSubdir?: string } = {}) {
    sb = new Sandbox();
    const p = sb.parent(opts);
    const runner = makeRunner();
    const guard = new ParentGuard({ runner, queue: new RepoQueue(), repoRoot: p.root, lockWaitMs: 40 });
    return { ...p, runner, guard };
  }

  it("leaves unrelated staged files staged and out of the commit (9.1)", async () => {
    const { root, guard, runner } = setup();
    write(join(root, "Agent", "a.md"), "a\n");
    write(join(root, "Other", "keep.md"), "o\n");
    git(root, "add", "Other/keep.md");
    await guard.stagePaths("Agent", ["Agent/a.md"]);
    const before = git(root, "diff", "--cached", "--name-only");
    expect(before.split("\n").sort()).toEqual(["Agent/a.md", "Other/keep.md"]);

    await guard.commitPaths("Agent", "agent: add a", ["Agent/a.md"]);

    expect(git(root, "show", "--name-only", "--format=", "HEAD")).toBe("Agent/a.md");
    expect(git(root, "diff", "--cached", "--name-only")).toBe("Other/keep.md");
    expect(runner.log.forTarget("parent").length).toBeGreaterThan(0);
  });

  it("handles awkward folder names and a repo above the vault", async () => {
    const { root, guard } = setup({ vaultSubdir: "Vault" });
    const folder = `Vault/${AWKWARD_NAME}`;
    write(join(root, folder, "n é.md"), "x\n");
    await guard.stagePaths(folder, [`${folder}/n é.md`]);
    await guard.commitPaths(folder, "add", [`${folder}/n é.md`]);
    expect(git(root, "ls-files")).toContain(`${folder}/n é.md`);
  });

  it("refuses paths outside the folder before running anything", async () => {
    const { guard, runner } = setup();
    runner.log.clear();
    await expect(guard.stagePaths("Agent", ["Other/x.md"])).rejects.toMatchObject({ kind: "Blocked" });
    expect(runner.log.all()).toHaveLength(0);
  });

  it("removes a path from the index only, keeping files (7.7 groundwork)", async () => {
    const { root, guard } = setup();
    write(join(root, "Agent", "a.md"), "a\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "track");
    await guard.removeFromIndex("Agent", "Agent");
    expect(git(root, "ls-files", "Agent")).toBe("");
    expect(existsSync(join(root, "Agent", "a.md"))).toBe(true);
  });

  it("stops with a message when index.lock exists and never deletes it (9.2)", async () => {
    const { root, guard } = setup();
    write(join(root, "Agent", "a.md"), "a\n");
    const lock = join(root, ".git", "index.lock");
    writeFileSync(lock, "");
    const err = await guard.stagePaths("Agent", ["Agent/a.md"]).catch((e) => e);
    expect(err.kind).toBe("Locked");
    expect(err.message).toContain("index.lock");
    expect(existsSync(lock)).toBe(true);
  });

  it("retries once after a lock disappears during the wait", async () => {
    const { root, guard } = setup();
    write(join(root, "Agent", "a.md"), "a\n");
    const lock = join(root, ".git", "index.lock");
    writeFileSync(lock, "");
    setTimeout(() => {
      try { unlinkSync(lock); } catch { /* already gone */ }
    }, 10);
    await expect(guard.stagePaths("Agent", ["Agent/a.md"])).resolves.toBeUndefined();
  });

  it("status polling takes no optional locks and does not rewrite the index (9.4)", async () => {
    const { root, guard } = setup();
    write(join(root, "Agent", "a.md"), "a\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "t");
    // Make the index stale: same content, new mtime. A normal `git status` refreshes (rewrites) it.
    const f = join(root, "Agent", "a.md");
    const future = new Date(Date.now() + 60_000);
    utimesSync(f, future, future);
    const indexPath = join(root, ".git", "index");
    const before = readFileSync(indexPath);
    await guard.status("Agent");
    expect(readFileSync(indexPath).equals(before)).toBe(true);
    expect(existsSync(join(root, ".git", "index.lock"))).toBe(false);
    git(root, "status", "--porcelain");
    expect(readFileSync(indexPath).equals(before)).toBe(false);
  });

  it("never touches global git config (9.5)", async () => {
    sb = new Sandbox();
    const globalCfg = sb.path("global.gitconfig");
    writeFileSync(globalCfg, "[user]\n\tname = Global Person\n");
    const before = readFileSync(globalCfg);
    const runner = new GitRunner({ gitPath: "git", log: new CommandLog(), baseEnv: { ...isolatedEnv, GIT_CONFIG_GLOBAL: globalCfg } });
    const p = sb.parent();
    const guard = new ParentGuard({ runner, queue: new RepoQueue(), repoRoot: p.root, lockWaitMs: 20 });
    write(join(p.root, "Agent", "a.md"), "a\n");
    await guard.stagePaths("Agent", ["Agent/a.md"]);
    await guard.commitPaths("Agent", "m", ["Agent/a.md"]);
    await guard.status("Agent");
    expect(readFileSync(globalCfg).equals(before)).toBe(true);
  });

  it("a scripted run never issues a forbidden command on the parent (9.3)", async () => {
    const { root, guard, runner } = setup();
    write(join(root, "Agent", "a.md"), "a\n");
    write(join(root, "Agent", "b.md"), "b\n");
    await guard.stagePaths("Agent", ["Agent/a.md", "Agent/b.md"]);
    await guard.unstagePaths("Agent", ["Agent/b.md"]);
    await guard.commitPaths("Agent", "a", ["Agent/a.md"]);
    write(join(root, "Agent", "a.md"), "changed\n");
    await guard.restorePaths("Agent", ["Agent/a.md"]);
    await guard.status("Agent");
    const forbidden = /^(reset|clean|stash|checkout|rebase|merge|pull)$/;
    for (const e of runner.log.forTarget("parent")) {
      const verb = e.args.filter((a, i, all) => !a.startsWith("-") && all[i - 1] !== "-c")[0] ?? "";
      expect(verb).not.toMatch(forbidden);
      expect(e.args).not.toContain("-A");
      expect(e.args).not.toContain("-a");
    }
  });
});

describe("lock checks", () => {
  it("reports each busy marker by name and respects allow", async () => {
    sb = new Sandbox();
    const { root } = sb.parent();
    const runner = makeRunner();
    expect(await findBusyMarkers(runner, root)).toEqual([]);
    writeFileSync(join(root, ".git", "MERGE_HEAD"), "x\n");
    mkdirSync(join(root, ".git", "rebase-merge"));
    expect(await findBusyMarkers(runner, root)).toEqual(["MERGE_HEAD", "rebase-merge"]);
    await expect(assertWritable(runner, root, { waitMs: 10 })).rejects.toMatchObject({ kind: "Locked" });
    await expect(assertWritable(runner, root, { waitMs: 10, allow: ["MERGE_HEAD", "rebase-merge"] })).resolves.toBeUndefined();
  });

  it("resolves marker paths through a gitfile (linked worktree)", async () => {
    sb = new Sandbox();
    const { root } = sb.parent();
    const wt = sb.path("wt");
    git(root, "worktree", "add", "-q", "-b", "side", wt);
    expect(readFileSync(join(wt, ".git"), "utf8")).toMatch(/^gitdir:/);
    const runner = makeRunner();
    expect(await findBusyMarkers(runner, wt)).toEqual([]);
    const wtGitDir = git(wt, "rev-parse", "--absolute-git-dir");
    writeFileSync(join(wtGitDir, "index.lock"), "");
    expect(await findBusyMarkers(runner, wt)).toEqual(["index.lock"]);
    expect(await findBusyMarkers(runner, root)).toEqual([]);
  });
});
