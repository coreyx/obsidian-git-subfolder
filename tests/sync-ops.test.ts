import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NestedRepo } from "../src/core/repo";
import { RepoQueue } from "../src/git/queue";
import { Sandbox, git, makeRunner, write } from "./fixtures";

let sb: Sandbox | undefined;
let server: Server | undefined;
afterEach(async () => {
  sb?.cleanup();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

/** A remote, an "agent" clone that pushes to it, and `me`: the folder under test. */
function trio() {
  sb = new Sandbox();
  const remote = sb.remote();
  const agent = sb.seeded(remote, "agent", { "README.md": "seed\n", "shared.md": "base\n" });
  const dir = sb.clone(remote, "me");
  const repo = new NestedRepo({ runner: makeRunner(), queue: new RepoQueue(), lockWaitMs: 20 }, dir);
  return { remote, agent, dir, repo };
}

/** Commits a file in the agent clone and pushes it. */
function agentPush(agent: string, file: string, content: string, msg = "agent work"): void {
  write(join(agent, file), content);
  git(agent, "add", "-A");
  git(agent, "commit", "-q", "-m", msg);
  git(agent, "push", "-q");
}

describe("pull / push round trip (4.2)", () => {
  it("pulls an agent's commit and reports it", async () => {
    const { agent, dir, repo } = trio();
    agentPush(agent, "from-agent.md", "hi\n");
    await repo.fetch();
    expect((await repo.status()).branch.behind).toBe(1);
    const r = await repo.pull();
    expect(r.outcome).toBe("updated");
    expect(r.commits).toBe(1);
    expect(r.files).toEqual([{ status: "A", path: "from-agent.md" }]);
    expect(existsSync(join(dir, "from-agent.md"))).toBe(true);
    expect((await repo.pull()).outcome).toBe("up-to-date");
  });

  it("pushes local commits and the remote history matches git log", async () => {
    const { remote, dir, repo } = trio();
    write(join(dir, "mine.md"), "m\n");
    await repo.stageAll();
    await repo.commit("mine");
    expect((await repo.status()).branch.ahead).toBe(1);
    expect((await repo.push()).pushed).toBe(1);
    expect(git(remote, "log", "-1", "--format=%s", "main")).toBe("mine");
    expect((await repo.status()).branch.ahead).toBe(0);
  });

  it("sets the upstream on the first push of a new branch", async () => {
    const { remote, dir, repo } = trio();
    await repo.switchBranch("feature", true);
    write(join(dir, "f.md"), "f\n");
    await repo.stageAll();
    await repo.commit("f");
    await repo.push();
    expect(git(remote, "branch", "--list", "feature")).toContain("feature");
    expect((await repo.status()).branch.upstream).toBe("origin/feature");
  });

  it("explains when a folder has no remote or no upstream", async () => {
    sb = new Sandbox();
    const dir = sb.path("solo");
    write(join(dir, "a.md"), "a\n");
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "a");
    const repo = new NestedRepo({ runner: makeRunner(), queue: new RepoQueue() }, dir);
    await expect(repo.push()).rejects.toThrow(/no remote/);
    await expect(repo.pull()).rejects.toMatchObject({ kind: "NoUpstream" });
    await repo.addRemote("origin", "https://example.com/r.git");
    expect(await repo.remotes()).toEqual(["origin"]);
    expect(await repo.remoteUrl("origin")).toBe("https://example.com/r.git");
    expect(await repo.remoteUrl("nope")).toBeUndefined();
  });

  it("push is rejected after the remote moved ahead, with a pull-first kind", async () => {
    const { agent, dir, repo } = trio();
    agentPush(agent, "x.md", "x\n");
    write(join(dir, "mine.md"), "m\n");
    await repo.stageAll();
    await repo.commit("mine");
    await expect(repo.push()).rejects.toMatchObject({ kind: "NonFastForward" });
  });

  it("ff-only refuses a diverged pull with an explanation", async () => {
    const { agent, dir, repo } = trio();
    agentPush(agent, "x.md", "x\n");
    write(join(dir, "mine.md"), "m\n");
    await repo.stageAll();
    await repo.commit("mine");
    await repo.fetch();
    await expect(repo.pull("ff-only")).rejects.toMatchObject({ kind: "NonFastForward" });
  });

  it("merges a diverged pull cleanly with the default strategy", async () => {
    const { agent, dir, repo } = trio();
    agentPush(agent, "x.md", "x\n");
    write(join(dir, "mine.md"), "m\n");
    await repo.stageAll();
    await repo.commit("mine");
    await repo.fetch();
    const r = await repo.pull();
    expect(r.outcome).toBe("updated");
    expect(existsSync(join(dir, "x.md"))).toBe(true);
  });
});

describe("conflicts (4.4)", () => {
  /** Makes `me` and the agent edit the same line of shared.md. */
  async function conflicted() {
    const t = trio();
    agentPush(t.agent, "shared.md", "agent\n");
    writeFileSync(join(t.dir, "shared.md"), "mine\n");
    await t.repo.stageAll();
    await t.repo.commit("mine edit");
    await t.repo.fetch();
    return t;
  }

  it("lists conflicted files, leaves them for the user, and can abort", async () => {
    const { dir, repo } = await conflicted();
    const r = await repo.pull();
    expect(r.outcome).toBe("conflict");
    expect(r.conflicts).toEqual(["shared.md"]);
    expect(await repo.isMerging()).toBe(true);
    expect(readFileSync(join(dir, "shared.md"), "utf8")).toContain("<<<<<<<");
    await repo.abortMerge();
    expect(await repo.isMerging()).toBe(false);
    expect(readFileSync(join(dir, "shared.md"), "utf8").replace(/\r/g, "")).toBe("mine\n");
  });

  it("allows concluding the merge after the user resolves the file", async () => {
    const { dir, repo } = await conflicted();
    await repo.pull();
    writeFileSync(join(dir, "shared.md"), "resolved\n");
    await repo.stage(["shared.md"]);
    await repo.commit("merge resolved");
    expect(await repo.isMerging()).toBe(false);
    expect(git(dir, "log", "-1", "--format=%s")).toBe("merge resolved");
  });
});

describe("branches (4.5)", () => {
  it("lists, creates and switches branches", async () => {
    const { repo } = trio();
    await repo.switchBranch("topic", true);
    const names = (await repo.branches()).map((b) => [b.name, b.current]);
    expect(names).toEqual(expect.arrayContaining([["main", false], ["topic", true]]));
    await repo.switchBranch("main");
    expect((await repo.branches()).find((b) => b.current)?.name).toBe("main");
    expect((await repo.branches()).find((b) => b.name === "main")?.upstream).toBe("origin/main");
  });

  it("refuses to switch with changes that would be overwritten, and does not force", async () => {
    const { dir, repo } = trio();
    await repo.switchBranch("topic", true);
    writeFileSync(join(dir, "shared.md"), "topic version\n");
    await repo.stageAll();
    await repo.commit("topic edit");
    await repo.switchBranch("main");
    writeFileSync(join(dir, "shared.md"), "dirty local edit\n");
    const err = await repo.switchBranch("topic").catch((e) => e);
    expect(err.kind).toBe("DirtyTree");
    expect(readFileSync(join(dir, "shared.md"), "utf8").replace(/\r/g, "")).toBe("dirty local edit\n");
    expect((await repo.branches()).find((b) => b.current)?.name).toBe("main");
  });
});

describe("remote failures (11.2)", () => {
  it("an unreachable remote fails fast with RemoteUnreachable", async () => {
    const { dir, repo } = trio();
    git(dir, "remote", "set-url", "origin", "http://127.0.0.1:9/nothing.git");
    const started = Date.now();
    const err = await repo.fetch().catch((e) => e);
    expect(err.kind).toBe("RemoteUnreachable");
    expect(Date.now() - started).toBeLessThan(15000);
  });

  it("a remote that demands credentials fails with Auth instead of hanging", async () => {
    const { dir, repo } = trio();
    server = createServer((_req, res) => {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="x"' });
      res.end();
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    git(dir, "remote", "set-url", "origin", `http://127.0.0.1:${port}/private.git`);
    const started = Date.now();
    const err = await repo.fetch().catch((e) => e);
    expect(err.kind).toBe("Auth");
    expect(Date.now() - started).toBeLessThan(15000);
  });
});
