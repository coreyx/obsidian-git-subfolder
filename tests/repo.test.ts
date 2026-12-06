import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NestedRepo } from "../src/core/repo";
import { renderCommitMessage } from "../src/core/commitMessage";
import { RepoQueue } from "../src/git/queue";
import { GitRunner } from "../src/git/runner";
import { CommandLog } from "../src/git/log";
import { AWKWARD_NAME, Sandbox, git, isolatedEnv, makeRunner, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A fresh nested repository with one commit, wrapped in a NestedRepo. */
function setup(name = "agent") {
  sb = new Sandbox();
  const dir = sb.path(name);
  write(join(dir, "a.md"), "one\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return { dir, repo: new NestedRepo({ runner: makeRunner(), queue: new RepoQueue(), lockWaitMs: 20 }, dir) };
}

describe("NestedRepo status (4.1)", () => {
  it("shows an edited note as changed, and groups staged / unstaged / untracked", async () => {
    const { dir, repo } = setup();
    expect((await repo.status()).unstaged).toEqual([]);
    writeFileSync(join(dir, "a.md"), "two\n");
    write(join(dir, "new é.md"), "n\n");
    const s = await repo.status();
    expect(s.branch.head).toBe("main");
    expect(s.hasCommits).toBe(true);
    expect(s.unstaged.map((c) => c.path)).toEqual(["a.md"]);
    expect(s.untracked.map((c) => c.path)).toEqual(["new é.md"]);
    await repo.stage(["a.md"]);
    const s2 = await repo.status();
    expect(s2.staged.map((c) => c.path)).toEqual(["a.md"]);
    expect(s2.unstaged).toEqual([]);
  });

  it("reports a file changed in both index and working tree in both lists", async () => {
    const { dir, repo } = setup();
    writeFileSync(join(dir, "a.md"), "two\n");
    await repo.stage(["a.md"]);
    writeFileSync(join(dir, "a.md"), "three\n");
    const s = await repo.status();
    expect(s.staged).toHaveLength(1);
    expect(s.unstaged).toHaveLength(1);
  });

  it("works for a repository with no commits yet", async () => {
    sb = new Sandbox();
    const dir = sb.path("empty");
    write(join(dir, "x.md"), "x\n");
    git(dir, "init", "-q", "-b", "main");
    const repo = new NestedRepo({ runner: makeRunner(), queue: new RepoQueue() }, dir);
    const s = await repo.status();
    expect(s.hasCommits).toBe(false);
    expect(s.untracked).toHaveLength(1);
    await repo.stage(["x.md"]);
    await repo.unstage(["x.md"]);
    expect((await repo.status()).untracked).toHaveLength(1);
  });
});

describe("NestedRepo staging, discard, diff and commit", () => {
  it("stage, unstage, stageAll and unstageAll round trip", async () => {
    const { dir, repo } = setup();
    write(join(dir, "b.md"), "b\n");
    write(join(dir, "c.md"), "c\n");
    await repo.stageAll();
    expect((await repo.status()).staged.map((c) => c.path).sort()).toEqual(["b.md", "c.md"]);
    await repo.unstage(["b.md"]);
    expect((await repo.status()).staged.map((c) => c.path)).toEqual(["c.md"]);
    await repo.unstageAll();
    expect((await repo.status()).staged).toEqual([]);
  });

  it("discard restores a tracked file and deletes an untracked one (4.3)", async () => {
    const { dir, repo } = setup();
    writeFileSync(join(dir, "a.md"), "changed\n");
    write(join(dir, "junk.md"), "x\n");
    const s = await repo.status();
    await repo.discard([...s.unstaged, ...s.untracked]);
    expect(readFileSync(join(dir, "a.md"), "utf8").replace(/\r/g, "")).toBe("one\n");
    expect(existsSync(join(dir, "junk.md"))).toBe(false);
    const after = await repo.status();
    expect(after.unstaged.length + after.untracked.length).toBe(0);
  });

  it("discard never deletes outside the folder", async () => {
    const { repo } = setup();
    await expect(repo.discard([{ path: "../escape.md", index: "?", worktree: "?", kind: "untracked", isSubmodule: false }])).rejects.toThrow(/outside the folder/);
  });

  it("shows diffs for unstaged, staged and untracked files", async () => {
    const { dir, repo } = setup();
    writeFileSync(join(dir, "a.md"), "two\n");
    expect(await repo.diff("a.md")).toContain("+two");
    await repo.stage(["a.md"]);
    expect(await repo.diff("a.md", { staged: true })).toContain("+two");
    write(join(dir, "n.md"), "fresh\n");
    expect(await repo.diff("n.md", { untracked: true })).toContain("+fresh");
  });

  it("commits staged files and returns the new sha", async () => {
    const { dir, repo } = setup();
    writeFileSync(join(dir, "a.md"), "two\n");
    await repo.stage(["a.md"]);
    const r = await repo.commit("second");
    expect(r.sha).toBe(git(dir, "rev-parse", "HEAD"));
    expect(git(dir, "log", "-1", "--format=%s")).toBe("second");
  });

  it("commits the first commit of an empty repository", async () => {
    sb = new Sandbox();
    const dir = sb.path("fresh");
    write(join(dir, "x.md"), "x\n");
    git(dir, "init", "-q", "-b", "main");
    const repo = new NestedRepo({ runner: makeRunner(), queue: new RepoQueue() }, dir);
    await repo.stageAll();
    await repo.commit("initial");
    expect(git(dir, "log", "-1", "--format=%s")).toBe("initial");
  });

  it("blocks an empty message (4.6) and a commit with nothing staged", async () => {
    const { dir, repo } = setup();
    writeFileSync(join(dir, "a.md"), "two\n");
    await repo.stage(["a.md"]);
    await expect(repo.commit("   ")).rejects.toThrow(/commit message/);
    expect(git(dir, "log", "--format=%s")).toBe("first");
    await repo.commit("ok");
    await expect(repo.commit("again")).rejects.toMatchObject({ kind: "NothingToCommit" });
  });

  it("explains a missing identity instead of inventing one (11.3)", async () => {
    sb = new Sandbox();
    const dir = sb.path("noid");
    write(join(dir, "x.md"), "x\n");
    git(dir, "init", "-q", "-b", "main");
    // No identity anywhere: strip the fixture's author and committer variables.
    const env = { ...isolatedEnv, GIT_AUTHOR_NAME: undefined, GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_NAME: undefined, GIT_COMMITTER_EMAIL: undefined, EMAIL: undefined, GIT_CONFIG_NOSYSTEM: "1" };
    const runner = new GitRunner({ gitPath: "git", log: new CommandLog(), baseEnv: env as NodeJS.ProcessEnv });
    const repo = new NestedRepo({ runner, queue: new RepoQueue() }, dir);
    await repo.stageAll();
    const err = await repo.commit("m").catch((e) => e);
    expect(err.kind).toBe("NoIdentity");
    expect(git(dir, "config", "--local", "--list")).not.toMatch(/^user\./m);
  });

  it("handles awkward folder names", async () => {
    const { repo, dir } = setup(AWKWARD_NAME);
    writeFileSync(join(dir, "a.md"), "two\n");
    await repo.stage(["a.md"]);
    await repo.commit("é");
    expect(git(dir, "log", "-1", "--format=%s")).toBe("é");
  });

  it("stops with a message when index.lock is present (9.2 for nested)", async () => {
    const { dir, repo } = setup();
    writeFileSync(join(dir, "a.md"), "two\n");
    writeFileSync(join(dir, ".git", "index.lock"), "");
    await expect(repo.stage(["a.md"])).rejects.toMatchObject({ kind: "Locked" });
    expect(existsSync(join(dir, ".git", "index.lock"))).toBe(true);
  });
});

describe("commit message template", () => {
  it("fills placeholders and leaves unknown ones visible", () => {
    const d = new Date(2026, 11, 5, 9, 7);
    expect(renderCommitMessage("update {{folder}} ({{count}} files) {{date}} {{nope}}", { folder: "Agent", count: 3, date: d })).toBe("update Agent (3 files) 2026-12-05 09:07 {{nope}}");
  });
});

describe("NestedRepo tracked remote (TASK-5)", () => {
  it("is undefined with no remote", async () => {
    const { repo } = setup();
    expect(await repo.trackedRemote()).toBeUndefined();
  });

  it("follows the remote the current branch tracks", async () => {
    const { dir, repo } = setup();
    git(dir, "remote", "add", "origin", "https://github.com/octo/one.git");
    git(dir, "remote", "add", "other", "https://github.com/octo/two.git");
    git(dir, "config", "branch.main.remote", "other");
    expect(await repo.trackedRemote()).toEqual({ name: "other", url: "https://github.com/octo/two.git" });
  });

  it("falls back to origin, then to the only remote", async () => {
    const { dir, repo } = setup();
    git(dir, "remote", "add", "forge", "https://github.com/octo/only.git");
    expect((await repo.trackedRemote())?.name).toBe("forge");
    git(dir, "remote", "add", "origin", "https://github.com/octo/one.git");
    expect((await repo.trackedRemote())?.name).toBe("origin");
    git(dir, "remote", "add", "third", "https://github.com/octo/three.git");
    git(dir, "remote", "remove", "origin");
    expect(await repo.trackedRemote()).toBeUndefined();
  });

  it("ignores a branch that tracks another local branch", async () => {
    const { dir, repo } = setup();
    git(dir, "remote", "add", "origin", "https://github.com/octo/one.git");
    git(dir, "config", "branch.main.remote", ".");
    expect((await repo.trackedRemote())?.name).toBe("origin");
  });

  it("removes credentials from the address it returns", async () => {
    const { dir, repo } = setup();
    git(dir, "remote", "add", "origin", "https://alice:s3cret-token@github.com/octo/one.git");
    const r = await repo.trackedRemote();
    expect(r?.url).toBe("https://github.com/octo/one.git");
    expect(JSON.stringify(r)).not.toContain("s3cret");
  });
});

describe("NestedRepo latest commits (TASK-6)", () => {
  /** A folder cloned from a remote, so it has an upstream. */
  function cloned() {
    sb = new Sandbox();
    const remote = sb.remote();
    sb.seeded(remote, "seed", { "a.md": "one\n" });
    const dir = sb.clone(remote, "agent");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "Tester");
    return { dir, remote, repo: new NestedRepo({ runner: makeRunner(), queue: new RepoQueue(), lockWaitMs: 20 }, dir) };
  }

  it("reports a pushed commit on both lines", async () => {
    const { repo } = cloned();
    const r = await repo.latestCommits();
    expect(r.local).toMatchObject({ pushed: true });
    expect(r.remote?.sha).toBe(r.local?.sha);
    expect(r.local?.shortSha).toBe(r.local?.sha.slice(0, 7));
    expect(r.local?.shortSha).toHaveLength(7);
  });

  it("flags an unpushed commit, and shows the remote's older one", async () => {
    const { dir, repo } = cloned();
    const before = (await repo.latestCommits()).remote?.sha;
    write(join(dir, "b.md"), "two\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "local work é");
    const r = await repo.latestCommits();
    expect(r.local).toMatchObject({ subject: "local work é", pushed: false });
    expect(r.remote?.sha).toBe(before);
    expect(r.local?.sha).not.toBe(r.remote?.sha);
  });

  it("has no remote line without an upstream, and calls a local-only commit unpushed", async () => {
    const { repo } = setup();
    const r = await repo.latestCommits();
    expect(r.remote).toBeUndefined();
    expect(r.local).toMatchObject({ subject: "first", pushed: false });
  });

  it("returns nothing for an empty repository", async () => {
    sb = new Sandbox();
    const dir = sb.path("empty");
    write(join(dir, "x.txt"), "x");
    git(dir, "init", "-q", "-b", "main");
    const repo = new NestedRepo({ runner: makeRunner(), queue: new RepoQueue(), lockWaitMs: 20 }, dir);
    expect(await repo.latestCommits()).toEqual({ remote: undefined });
  });

  it("sees a commit the remote gained after a fetch, as the remote line", async () => {
    const { repo, remote } = cloned();
    const other = sb!.clone(remote, "other");
    git(other, "config", "user.email", "t@example.com");
    git(other, "config", "user.name", "Tester");
    write(join(other, "c.md"), "three\n");
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "from the agent");
    git(other, "push", "-q", "origin", "main");
    expect((await repo.latestCommits()).remote?.subject).not.toBe("from the agent");
    git(repo.dir, "fetch", "-q");
    const r = await repo.latestCommits();
    expect(r.remote?.subject).toBe("from the agent");
    expect(r.local?.pushed).toBe(true);
  });
});
