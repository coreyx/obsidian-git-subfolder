import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { appendFileSync, mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { detectEnvironment, type EnvState } from "../src/core/detect";
import { FolderRegistry } from "../src/core/registry";
import type { PullRequestDeps } from "../src/core/prs";
import { FolderStore, type FolderSnapshot, type PullMoves, type StoreDeps } from "../src/core/store";
import { RepoQueue } from "../src/git/queue";
import { DEFAULT_SETTINGS, normalizeSettings, type PluginSettings } from "../src/settings";
import { Sandbox, git, hasSubtree, makeRunner, write } from "./fixtures";

let sb: Sandbox | undefined;
let server: Server | undefined;
afterEach(async () => {
  sb?.cleanup();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

/**
 * A vault whose parent repository is real, with `names` set up as independent
 * folders cloned from separate remotes, plus an "agent" clone per remote.
 */
async function vaultWith(names: string[], overrides: Partial<PluginSettings> = {}, extra: Partial<StoreDeps> = {}) {
  sb = new Sandbox();
  const { root, vault } = sb.parent();
  const settings = normalizeSettings({ ...DEFAULT_SETTINGS, ...overrides, folders: [] });
  const registry = new FolderRegistry(settings, async () => undefined);
  const runner = makeRunner();
  const env: EnvState = await detectEnvironment({ runner, vaultAbs: vault });
  const incoming: FolderSnapshot[] = [];
  const store = new FolderStore({
    runner, queue: new RepoQueue(), getEnv: () => env, settings, registry, lockWaitMs: 20, fetchJitterMs: 0,
    onIncoming: (s) => incoming.push(s),
    scheduler: { setInterval: () => 1, clearInterval: () => undefined },
    ...extra,
  });
  const folders: Record<string, { id: string; dir: string; agent: string; remote: string }> = {};
  for (const name of names) {
    const remote = sb.remote(`${name}.git`);
    const agent = sb.seeded(remote, `${name}-agent`, { "README.md": "seed\n", "shared.md": "base\n" });
    git(sb.root, "clone", "-q", remote, join(vault, name));
    appendFileSync(join(root, ".git", "info", "exclude"), `/${name}/\n`);
    const f = await registry.add(name, "independent");
    folders[name] = { id: f.id, dir: join(vault, name), agent, remote };
  }
  await store.refresh();
  return { root, vault, store, registry, settings, folders, incoming, runner };
}

function agentPush(agent: string, file: string, content: string): void {
  write(join(agent, file), content);
  git(agent, "add", "-A");
  git(agent, "commit", "-q", "-m", "agent work");
  git(agent, "push", "-q");
}

describe("Sync (14.1, 14.2, 14.3)", () => {
  it("one Sync press brings the agent's commit in and says so (14.1)", async () => {
    const v = await vaultWith(["Agent"]);
    const f = v.folders.Agent!;
    agentPush(f.agent, "from-agent.md", "hi\n");
    const r = await v.store.sync(f.id);
    expect(r.summary).toBe("Pulled 1 commit (1 file).");
    expect(existsSync(join(f.dir, "from-agent.md"))).toBe(true);
    expect(v.store.snapshot(f.id)?.behind).toBe(0);
  });

  it("pushes local commits when the remote has nothing new (14.2)", async () => {
    const v = await vaultWith(["Agent"]);
    const f = v.folders.Agent!;
    write(join(f.dir, "mine.md"), "m\n");
    git(f.dir, "add", "-A");
    git(f.dir, "commit", "-q", "-m", "mine");
    const r = await v.store.sync(f.id);
    expect(r.summary).toBe("Pushed 1.");
    expect(git(f.remote, "log", "-1", "--format=%s", "main")).toBe("mine");
    expect((await v.store.sync(f.id)).summary).toBe("Already up to date.");
  });

  it("does both in one press: pulls, then pushes", async () => {
    const v = await vaultWith(["Agent"]);
    const f = v.folders.Agent!;
    agentPush(f.agent, "x.md", "x\n");
    write(join(f.dir, "mine.md"), "m\n");
    git(f.dir, "add", "-A");
    git(f.dir, "commit", "-q", "-m", "mine");
    const r = await v.store.sync(f.id);
    expect(r.summary).toBe("Pulled 1 commit (1 file). Pushed 2.");
  });

  it("a conflicting pull stops before any push and leaves the remote alone (14.3)", async () => {
    const v = await vaultWith(["Agent"]);
    const f = v.folders.Agent!;
    agentPush(f.agent, "shared.md", "agent\n");
    writeFileSync(join(f.dir, "shared.md"), "mine\n");
    git(f.dir, "add", "-A");
    git(f.dir, "commit", "-q", "-m", "mine");
    const remoteBefore = git(f.remote, "rev-parse", "main");
    const r = await v.store.sync(f.id);
    expect(r.stopped).toBe("conflict");
    expect(r.pushed).toBe(0);
    expect(r.summary).toMatch(/conflicts in 1 file\. Nothing was pushed/);
    expect(git(f.remote, "rev-parse", "main")).toBe(remoteBefore);
    expect(v.store.snapshot(f.id)?.status?.conflicts.map((c) => c.path)).toEqual(["shared.md"]);
  });

  it("explains a folder with no remote and refuses unprepared folders", async () => {
    const v = await vaultWith([]);
    sb!.path("x");
    write(join(v.vault, "Solo", "a.md"), "a\n");
    git(join(v.vault, "Solo"), "init", "-q", "-b", "main");
    appendFileSync(join(v.root, ".git", "info", "exclude"), "/Solo/\n");
    const solo = await v.registry.add("Solo", "independent");
    await expect(v.store.sync(solo.id)).rejects.toThrow(/no remote/);
    write(join(v.vault, "Exposed", "a.md"), "a\n");
    git(join(v.vault, "Exposed"), "init", "-q", "-b", "main");
    const exposed = await v.registry.add("Exposed", "independent");
    await expect(v.store.sync(exposed.id)).rejects.toThrow(/broken embedded repository/);
  });
});

describe("Incoming changes (14.5)", () => {
  it("lists the commits and files waiting on the remote, with a diff for each file", async () => {
    const v = await vaultWith(["Agent"]);
    const f = v.folders.Agent!;
    agentPush(f.agent, "from-agent.md", "hello agent\n");
    await v.store.fetch(f.id);
    const snap = v.store.snapshot(f.id)!;
    expect(snap.behind).toBe(1);
    expect(snap.incoming?.commits.map((c) => c.subject)).toEqual(["agent work"]);
    expect(snap.incoming?.files).toEqual([{ status: "A", path: "from-agent.md" }]);
    const repo = v.store.services(snap.folder, snap.state).repo!;
    expect(await repo.incomingDiff("from-agent.md")).toContain("+hello agent");
    expect(existsSync(join(f.dir, "from-agent.md"))).toBe(false);
  });
});

describe("Auto-fetch (14.4, 14.7)", () => {
  it("shows new remote commits without touching the working tree, and notifies once per change (14.4)", async () => {
    const v = await vaultWith(["Agent"]);
    const f = v.folders.Agent!;
    const before = readFileSync(join(f.dir, "README.md"), "utf8");
    agentPush(f.agent, "n.md", "n\n");
    await v.store.autoFetchTick();
    expect(v.store.snapshot(f.id)?.behind).toBe(1);
    expect(v.incoming).toHaveLength(1);
    expect(existsSync(join(f.dir, "n.md"))).toBe(false);
    expect(readFileSync(join(f.dir, "README.md"), "utf8")).toBe(before);
    await v.store.autoFetchTick();
    expect(v.incoming).toHaveLength(1);
    agentPush(f.agent, "n2.md", "n\n");
    await v.store.autoFetchTick();
    expect(v.incoming).toHaveLength(2);
  });

  it("does not notify when notifications are off", async () => {
    const v = await vaultWith(["Agent"], { notifyOnIncoming: false });
    agentPush(v.folders.Agent!.agent, "n.md", "n\n");
    await v.store.autoFetchTick();
    expect(v.incoming).toHaveLength(0);
  });

  it("pulls automatically only when the folder is clean and the pull fast-forwards (14.7)", async () => {
    const v = await vaultWith(["Clean", "Dirty"], { autoPullWhenSafe: true });
    const clean = v.folders.Clean!;
    const dirty = v.folders.Dirty!;
    agentPush(clean.agent, "a.md", "a\n");
    agentPush(dirty.agent, "b.md", "b\n");
    write(join(dirty.dir, "local-edit.md"), "uncommitted\n");
    await v.store.autoFetchTick();
    expect(existsSync(join(clean.dir, "a.md"))).toBe(true);
    expect(existsSync(join(dirty.dir, "b.md"))).toBe(false);
    expect(v.store.snapshot(dirty.id)?.behind).toBe(1);
  });

  it("never auto-pulls by default", async () => {
    const v = await vaultWith(["Agent"]);
    agentPush(v.folders.Agent!.agent, "a.md", "a\n");
    await v.store.autoFetchTick();
    expect(existsSync(join(v.folders.Agent!.dir, "a.md"))).toBe(false);
  });

  it("starts and stops the timer using the configured interval", async () => {
    const v = await vaultWith(["Agent"]);
    const calls: string[] = [];
    const store = new FolderStore({
      runner: v.runner, queue: new RepoQueue(), getEnv: () => ({ vaultAbs: v.vault } as EnvState), settings: v.settings, registry: v.registry,
      scheduler: { setInterval: (_f, ms) => (calls.push(`start ${ms}`), 7), clearInterval: (h) => calls.push(`stop ${String(h)}`) },
    });
    store.startAutoFetch();
    store.stopAutoFetch();
    v.settings.autoFetchMinutes = 0;
    store.startAutoFetch();
    expect(calls).toEqual(["start 300000", "stop 7"]);
  });
});

describe("Sync all (14.8)", () => {
  it("continues past a failing folder and reports each result", async () => {
    const v = await vaultWith(["Good", "Bad", "Other"]);
    agentPush(v.folders.Good!.agent, "g.md", "g\n");
    git(v.folders.Bad!.dir, "remote", "set-url", "origin", "http://127.0.0.1:9/nothing.git");
    agentPush(v.folders.Other!.agent, "o.md", "o\n");
    const out = await v.store.syncAll();
    expect(out.map((o) => [o.path, o.ok])).toEqual([["Good", true], ["Bad", false], ["Other", true]]);
    expect(out[1]?.error).toBeTruthy();
    expect(existsSync(join(v.folders.Other!.dir, "o.md"))).toBe(true);
  });
});

describe("Cancel (14.9)", () => {
  it("stops a sync stuck on a hanging remote and closes its connection", async () => {
    const v = await vaultWith(["Agent"]);
    const f = v.folders.Agent!;
    const sockets = new Set<Socket>();
    server = createServer(() => { /* never answers */ });
    server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    git(f.dir, "remote", "set-url", "origin", `http://127.0.0.1:${(server.address() as { port: number }).port}/slow.git`);
    const p = v.store.sync(f.id).catch((e) => e);
    await new Promise((r) => setTimeout(r, 1500));
    expect(sockets.size).toBeGreaterThan(0);
    v.store.cancel(f.id);
    const err = await p;
    expect(err.kind).toBe("Cancelled");
    await new Promise((r) => setTimeout(r, 500));
    expect(sockets.size).toBe(0);
    expect(v.store.snapshot(f.id)?.busy).toBeUndefined();
  });
});

describe.skipIf(!hasSubtree)("Sync for a subtree folder", () => {
  it("pulls the agent's commit and pushes local work, honouring the clean-tree rule", async () => {
    sb = new Sandbox();
    const remote = sb.remote();
    const agent = sb.seeded(remote, "agent", { "a.md": "base\n" });
    const { root, vault } = sb.parent();
    git(root, "subtree", "add", "--prefix=Agent", remote, "main", "--squash", "-m", "add subtree");
    const settings = normalizeSettings({});
    const registry = new FolderRegistry(settings, async () => undefined);
    await registry.add("Agent", "subtree", { subtree: { remote, branch: "main", squash: true } });
    const runner = makeRunner();
    const env = await detectEnvironment({ runner, vaultAbs: vault });
    const store = new FolderStore({ runner, queue: new RepoQueue(), getEnv: () => env, settings, registry, lockWaitMs: 20 });
    const id = registry.list()[0]!.id;

    agentPush(agent, "from-agent.md", "hi\n");
    const r1 = await store.sync(id);
    expect(r1.summary).toMatch(/Pulled/);
    expect(existsSync(join(vault, "Agent", "from-agent.md"))).toBe(true);

    write(join(vault, "Agent", "mine.md"), "m\n");
    git(root, "add", "Agent/mine.md");
    git(root, "commit", "-q", "-m", "mine", "--", "Agent/mine.md");
    const r2 = await store.sync(id);
    expect(r2.pushed).toBeGreaterThanOrEqual(0);
    expect(git(remote, "ls-tree", "--name-only", "main")).toContain("mine.md");

    writeFileSync(join(vault, "Home.md"), "dirty\n");
    git(agent, "pull", "-q");
    agentPush(agent, "again.md", "x\n");
    await expect(store.sync(id)).rejects.toThrow(/clean vault repository/);
  });
});

describe("Remote links and latest commits (TASK-7)", () => {
  it("gives an unknown server's folder its commits but no web links", async () => {
    const v = await vaultWith(["Agent"]);
    const snap = v.store.snapshot(v.folders.Agent!.id)!;
    expect(snap.links?.name).toBe("origin");
    expect(snap.links?.parsed).toBeUndefined();
    expect(snap.latest?.local).toMatchObject({ pushed: true });
    expect(snap.latest?.remote?.sha).toBe(snap.latest?.local?.sha);
  });

  it("builds web details for a known server, and for one the user listed", async () => {
    const v = await vaultWith(["Agent"]);
    const id = v.folders.Agent!.id;
    git(v.folders.Agent!.dir, "remote", "set-url", "origin", "https://alice:s3cret-token@github.com/octo/demo.git");
    await v.store.refresh(id);
    const known = v.store.snapshot(id)!;
    expect(known.links?.parsed).toMatchObject({ kind: "github", path: "octo/demo" });
    expect(known.links?.url).toBe("https://github.com/octo/demo.git");
    expect(JSON.stringify(known.links)).not.toContain("s3cret");

    git(v.folders.Agent!.dir, "remote", "set-url", "origin", "git@git.example.com:me/notes.git");
    await v.store.refresh(id);
    expect(v.store.snapshot(id)!.links?.parsed).toBeUndefined();
    v.settings.customHosts.push({ host: "git.example.com", kind: "forgejo" });
    await v.store.refresh(id);
    expect(v.store.snapshot(id)!.links?.parsed).toMatchObject({ kind: "forgejo", path: "me/notes" });
  });

  it("flags a local commit that has not been pushed", async () => {
    const v = await vaultWith(["Agent"]);
    const id = v.folders.Agent!.id;
    write(join(v.folders.Agent!.dir, "new.md"), "x\n");
    git(v.folders.Agent!.dir, "add", "-A");
    git(v.folders.Agent!.dir, "commit", "-q", "-m", "mine");
    await v.store.refresh(id);
    expect(v.store.snapshot(id)!.latest?.local).toMatchObject({ subject: "mine", pushed: false });
  });

  it("leaves both empty, without an error, when the folder has no remote", async () => {
    const v = await vaultWith(["Agent"]);
    const id = v.folders.Agent!.id;
    git(v.folders.Agent!.dir, "remote", "remove", "origin");
    await v.store.refresh(id);
    const snap = v.store.snapshot(id)!;
    expect(snap.links).toBeUndefined();
    expect(snap.error).toBeUndefined();
    expect(snap.latest?.local).toMatchObject({ pushed: false });
  });
});

describe.skipIf(!hasSubtree)("Remote links for a subtree (TASK-7)", () => {
  it("uses the recorded remote and last-seen commit, with no local commit line", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent();
    const remote = sb.remote();
    sb.seeded(remote, "agent", { "a.md": "x\n" });
    git(root, "subtree", "add", "--prefix=Agent", remote, "main", "--squash", "-m", "add");
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, folders: [] });
    const registry = new FolderRegistry(settings, async () => undefined);
    const f = await registry.add("Agent", "subtree", { subtree: { remote: "https://github.com/octo/demo.git", branch: "main", squash: true, lastRemoteSha: "0123456789abcdef0123456789abcdef01234567" } });
    // A hand-edited settings file could still hold credentials, so the store must not pass them on.
    f.subtree!.remote = "https://alice:tok-123@github.com/octo/demo.git";
    const runner = makeRunner();
    const env: EnvState = await detectEnvironment({ runner, vaultAbs: vault });
    const store = new FolderStore({ runner, queue: new RepoQueue(), getEnv: () => env, settings, registry, lockWaitMs: 20, scheduler: { setInterval: () => 1, clearInterval: () => undefined } });
    await store.refresh();
    const snap = store.snapshot(f.id)!;
    expect(snap.links?.parsed).toMatchObject({ kind: "github", path: "octo/demo" });
    expect(snap.links?.url).toBe("https://github.com/octo/demo.git");
    expect(JSON.stringify([snap.links, snap.latest])).not.toContain("tok-123");
    expect(snap.latest?.local).toBeUndefined();
    expect(snap.latest?.remote).toMatchObject({ sha: "0123456789abcdef0123456789abcdef01234567", shortSha: "0123456" });
  });
});

describe("Pull request lookups in the store (TASK-11)", () => {
  /** Scripted pull request dependencies; `gate` lets a test hold an answer back. */
  function prDeps() {
    const calls: { repo: string }[] = [];
    const gates: (() => void)[] = [];
    const deps: PullRequestDeps = {
      runTool: async (_exe, args, options) => {
        calls.push({ repo: String(args[args.indexOf("--repo") + 1]) });
        if (options?.signal?.aborted) throw new Error("aborted");
        const rows = JSON.stringify([{ number: calls.length, title: `PR ${calls.length}`, author: { login: "a" }, isDraft: false, headRefName: "b" }]);
        return { stdout: rows, stderr: "", code: 0 };
      },
      httpGet: async () => ({ status: 200, body: "[]" }),
      getSecret: () => null,
      settings: { ghPath: "" },
    };
    return { deps, calls, gates };
  }

  /** A vault whose folder's remote is shown as a GitHub address but really fetches from the local test remote. */
  async function githubVault(show: boolean, d = prDeps()) {
    const v = await vaultWith(["Agent"], { showPullRequests: show }, { pullRequests: d.deps });
    const f = v.folders.Agent!;
    git(f.dir, "config", `url.${f.remote.replace(/\\/g, "/")}.insteadOf`, "https://github.com/octo/demo.git");
    git(f.dir, "remote", "set-url", "origin", "https://github.com/octo/demo.git");
    await v.store.refresh();
    return { ...v, f, d };
  }

  it("does nothing while the setting is off, even after a sync and a fetch", async () => {
    const v = await githubVault(false);
    await v.store.fetch(v.f.id);
    await v.store.sync(v.f.id);
    await v.store.pullRequestsSettled();
    expect(v.d.calls).toHaveLength(0);
    expect(v.store.pullRequestView(v.f.id)).toEqual({ state: undefined, at: undefined, loading: false });
  });

  it("looks up after a sync and after a fetch, but not on a plain status refresh", async () => {
    const v = await githubVault(true);
    await v.store.refresh();
    await v.store.pullRequestsSettled();
    expect(v.d.calls).toHaveLength(0);
    await v.store.fetch(v.f.id);
    await v.store.pullRequestsSettled();
    expect(v.d.calls).toHaveLength(1);
    await v.store.sync(v.f.id);
    await v.store.pullRequestsSettled();
    expect(v.d.calls).toHaveLength(2);
    expect(v.d.calls[0]!.repo).toBe("octo/demo");
    const view = v.store.pullRequestView(v.f.id);
    expect(view.loading).toBe(false);
    expect(view.state).toMatchObject({ kind: "ok" });
    expect(view.at).toBeGreaterThan(0);
  });

  it("looks up on request", async () => {
    const v = await githubVault(true);
    await v.store.refreshPullRequests(v.f.id);
    expect(v.d.calls).toHaveLength(1);
    const state = v.store.pullRequestView(v.f.id).state;
    if (state?.kind !== "ok") throw new Error("expected ok");
    expect(state.items[0]!.url).toBe("https://github.com/octo/demo/pull/1");
  });

  it("tells the view when a lookup starts and when it ends", async () => {
    const v = await githubVault(true);
    const seen: boolean[] = [];
    v.store.subscribe(() => seen.push(v.store.pullRequestView(v.f.id).loading));
    await v.store.refreshPullRequests(v.f.id);
    expect(seen[0]).toBe(true);
    expect(seen.at(-1)).toBe(false);
  });

  it("drops the answer of a lookup that a newer one replaced", async () => {
    const d = prDeps();
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let n = 0;
    d.deps.runTool = async (_e, args, options) => {
      const mine = ++n;
      if (mine === 1) await hold;
      const rows = JSON.stringify([{ number: mine, title: `answer ${mine}`, author: { login: "a" }, isDraft: false, headRefName: "b" }]);
      void options; void args;
      return { stdout: rows, stderr: "", code: 0 };
    };
    const v = await githubVault(true, d);
    const first = v.store.refreshPullRequests(v.f.id);
    await v.store.refreshPullRequests(v.f.id);
    release();
    await first;
    const state = v.store.pullRequestView(v.f.id).state;
    if (state?.kind !== "ok") throw new Error("expected ok");
    expect(state.items[0]!.title).toBe("answer 2");
  });

  it("clears the list when the setting is turned off", async () => {
    const v = await githubVault(true);
    await v.store.refreshPullRequests(v.f.id);
    expect(v.store.pullRequestView(v.f.id).state).toBeDefined();
    v.settings.showPullRequests = false;
    await v.store.refreshPullRequests();
    expect(v.store.pullRequestView(v.f.id).state).toBeUndefined();
  });

  it("cancels a running lookup when the store is disposed", async () => {
    const d = prDeps();
    let aborted = false;
    d.deps.runTool = (_e, _a, options) => new Promise((_, reject) => options?.signal?.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }));
    const v = await githubVault(true, d);
    const run = v.store.refreshPullRequests(v.f.id);
    v.store.dispose();
    await run;
    expect(aborted).toBe(true);
    expect(v.store.pullRequestView(v.f.id).state).toBeUndefined();
  });

  it("shows a folder with an unknown server as not supported, without calling anything", async () => {
    const d = prDeps();
    const v = await vaultWith(["Agent"], { showPullRequests: true }, { pullRequests: d.deps });
    await v.store.refreshPullRequests(v.folders.Agent!.id);
    expect(d.calls).toHaveLength(0);
    expect(v.store.pullRequestView(v.folders.Agent!.id).state).toEqual({ kind: "unsupported-host" });
  });
});

describe("Tracking what a pull moved (link-repair TASK-2)", () => {
  /** Pushes a rename from the agent's clone, the way a remote author or a script would. */
  function agentMove(agent: string, from: string, to: string, edit?: string): void {
    mkdirSync(dirname(join(agent, to)), { recursive: true });
    git(agent, "mv", from, to);
    if (edit) appendFileSync(join(agent, to), edit);
    git(agent, "add", "-A");
    git(agent, "commit", "-q", "-m", "move");
    git(agent, "push", "-q");
  }

  /** Records the hook calls in order. */
  function hooks(v: Awaited<ReturnType<typeof vaultWith>>) {
    const calls: string[] = [];
    const seen: PullMoves[] = [];
    v.store.pullHooks = {
      before: async () => { calls.push("before"); },
      after: async (_f, m) => { calls.push("after"); seen.push(m); },
    };
    return { calls, seen };
  }

  it("reports a move to another folder and a rename in place, as vault paths, after a sync", async () => {
    const v = await vaultWith(["Agent"]);
    const f = v.folders.Agent!;
    const h = hooks(v);
    agentMove(f.agent, "shared.md", "sub/shared.md");
    await v.store.sync(f.id);
    expect(h.calls).toEqual(["before", "after"]);
    expect(h.seen[0]!.moves).toEqual([{ from: "Agent/shared.md", to: "Agent/sub/shared.md", similarity: 100 }]);
    agentMove(f.agent, "README.md", "README2.md");
    await v.store.sync(f.id);
    expect(h.seen[1]!.moves.map((m) => `${m.from}>${m.to}`)).toEqual(["Agent/README.md>Agent/README2.md"]);
  });

  it("reports a folder move as one move per file, and a case-only rename", async () => {
    const v = await vaultWith(["Agent"]);
    const f = v.folders.Agent!;
    const h = hooks(v);
    agentMove(f.agent, "README.md", "docs/README.md");
    agentMove(f.agent, "shared.md", "docs/shared.md");
    await v.store.sync(f.id);
    expect(h.seen[0]!.moves.map((m) => m.to).sort()).toEqual(["Agent/docs/README.md", "Agent/docs/shared.md"]);
    agentMove(f.agent, "docs/README.md", "docs/Readme.md");
    await v.store.sync(f.id);
    expect(h.seen[1]!.moves.map((m) => m.to)).toEqual(["Agent/docs/Readme.md"]);
  });

  it("reports a move that also edits the file with Git's similarity, or as a removal when too different", async () => {
    const v = await vaultWith(["Agent"]);
    const f = v.folders.Agent!;
    const h = hooks(v);
    agentMove(f.agent, "shared.md", "sub/shared.md", "a few more words\n");
    await v.store.sync(f.id);
    const m = h.seen[0]!;
    expect(m.moves.length + m.removed.length).toBeGreaterThan(0);
    if (m.moves[0]) expect(m.moves[0].similarity).toBeLessThan(100);
  });

  it("does not report moves when the pull changed nothing, and never fails the sync if a hook throws", async () => {
    const v = await vaultWith(["Agent"]);
    const f = v.folders.Agent!;
    const h = hooks(v);
    await v.store.sync(f.id);
    expect(h.calls).toEqual(["before"]);
    v.store.pullHooks = { before: async () => { throw new Error("boom"); }, after: async () => { throw new Error("boom"); } };
    agentMove(f.agent, "shared.md", "sub/shared.md");
    await expect(v.store.sync(f.id)).resolves.toMatchObject({ summary: expect.stringMatching(/Pulled/) });
  });
});

describe("a partial folder (partial-repository-folders TASK-7)", () => {
  it("knows its included paths and counts only the waiting commits that touch them", async () => {
    const w = await vaultWith(["Code"]);
    const f = w.folders.Code!;
    git(f.dir, "sparse-checkout", "set", "--no-cone", "/README.md");
    agentPush(f.agent, "shared.md", "other change\n");
    git(f.dir, "fetch", "-q");
    await w.store.refresh();
    let snap = w.store.snapshot(f.id)!;
    expect(snap.sparse).toEqual(["README.md"]);
    expect(snap.behind).toBe(1);
    expect(snap.behindIncluded).toBe(0);
    expect(snap.incoming?.commits).toEqual([]);

    agentPush(f.agent, "README.md", "changed\n");
    git(f.dir, "fetch", "-q");
    await w.store.refresh();
    snap = w.store.snapshot(f.id)!;
    expect(snap.behind).toBe(2);
    expect(snap.behindIncluded).toBe(1);
  });

  it("leaves a whole repository unscoped", async () => {
    const w = await vaultWith(["Whole"]);
    expect(w.store.snapshot(w.folders.Whole!.id)!.sparse).toBeUndefined();
    expect(w.store.snapshot(w.folders.Whole!.id)!.behindIncluded).toBeUndefined();
  });
});

describe("refreshing only some folders (scale-and-archive TASK-2, TASK-3)", () => {
  const wait = (ms = 8): Promise<void> => new Promise((r) => setTimeout(r, ms));

  it("refreshSome reads the named folders and leaves the others alone", async () => {
    const v = await vaultWith(["alpha", "beta", "gamma"]);
    const before = Object.fromEntries(Object.entries(v.folders).map(([n, f]) => [n, v.store.snapshot(f.id)!.refreshedAt]));
    await wait();
    let heard = 0;
    v.store.subscribe(() => heard++);
    await v.store.refreshSome([v.folders.beta!.id]);
    expect(v.store.snapshot(v.folders.beta!.id)!.refreshedAt).toBeGreaterThan(before.beta!);
    expect(v.store.snapshot(v.folders.alpha!.id)!.refreshedAt).toBe(before.alpha);
    expect(v.store.snapshot(v.folders.gamma!.id)!.refreshedAt).toBe(before.gamma);
    expect(heard).toBe(1);
  });

  it("refreshStale reads the longest-unread folders first, up to the batch, and skips recent ones", async () => {
    const v = await vaultWith(["alpha", "beta", "gamma"]);
    const at = (n: string): number => v.store.snapshot(v.folders[n]!.id)!.refreshedAt!;
    await wait();
    await v.store.refreshSome([v.folders.alpha!.id]);
    const oldest = ["beta", "gamma"].sort((a, b) => at(a) - at(b))[0]!;
    const stamp = at(oldest);
    await wait();
    expect(await v.store.refreshStale(60_000, 5)).toBe(0);
    expect(await v.store.refreshStale(0, 1, Date.now() + 1000)).toBe(1);
    expect(at(oldest)).toBeGreaterThan(stamp);
    expect(await v.store.refreshStale(0, 10, Date.now() + 1000)).toBe(3);
  });
});

describe("spreading out fetches (scale-and-archive TASK-4)", () => {
  /** Replaces `fetch` with a slow stand-in that records how many run together, and in what order they start. */
  function spy(v: Awaited<ReturnType<typeof vaultWith>>, hostOf: (id: string) => string) {
    const state = { now: 0, peak: 0, perHostPeak: new Map<string, number>(), perHost: new Map<string, number>(), order: [] as string[] };
    for (const f of Object.values(v.folders)) {
      (v.store as unknown as { snapshots: Map<string, { links?: unknown }> }).snapshots.get(f.id)!.links = { url: `https://${hostOf(f.id)}/o/r.git` };
    }
    v.store.fetch = async (id: string) => {
      const h = hostOf(id);
      state.order.push(id);
      state.peak = Math.max(state.peak, ++state.now);
      state.perHost.set(h, (state.perHost.get(h) ?? 0) + 1);
      state.perHostPeak.set(h, Math.max(state.perHostPeak.get(h) ?? 0, state.perHost.get(h)!));
      await new Promise((r) => setTimeout(r, 15));
      state.now--;
      state.perHost.set(h, state.perHost.get(h)! - 1);
    };
    return state;
  }
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"];

  it("fetches a few folders at a time and no more than two from one server", async () => {
    const v = await vaultWith(names);
    const hosts = new Map(names.map((n, i) => [v.folders[n]!.id, i < 6 ? "git.example.com" : "other.example.net"]));
    const s = spy(v, (id) => hosts.get(id)!);
    await v.store.fetchAll();
    expect(s.order).toHaveLength(8);
    expect(s.peak).toBeLessThanOrEqual(3);
    expect(s.perHostPeak.get("git.example.com")).toBeLessThanOrEqual(2);
  });

  it("fetches the folder fetched longest ago first", async () => {
    const v = await vaultWith(["a", "b", "c"]);
    const s = spy(v, (id) => id);
    await v.store.fetchAll({ parallel: 1, perHost: 1, jitterMs: 0 });
    const first = [...s.order];
    s.order.length = 0;
    // Pretend the middle folder was fetched a long time ago and the others just now.
    (v.store as unknown as { fetchedAt: Map<string, number> }).fetchedAt.set(first[1]!, 1);
    await v.store.fetchAll({ parallel: 1, perHost: 1, jitterMs: 0 });
    expect(s.order[0]).toBe(first[1]);
  });

  it("does not start an automatic round while the previous one is still running", async () => {
    const v = await vaultWith(["a", "b"]);
    const s = spy(v, (id) => id);
    await Promise.all([v.store.autoFetchTick(), v.store.autoFetchTick()]);
    expect(s.order).toHaveLength(2);
  });
});
