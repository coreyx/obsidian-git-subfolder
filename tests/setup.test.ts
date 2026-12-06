import { afterEach, describe, expect, it } from "vitest";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { detectEnvironment } from "../src/core/detect";
import { executePlan, type PlanContext, type PlanReport } from "../src/core/plan";
import { FolderRegistry } from "../src/core/registry";
import { gatherSetupFacts, planSetup, type SetupSpec } from "../src/core/plans/setup";
import { ParentGuard } from "../src/git/guard";
import { RepoQueue } from "../src/git/queue";
import { normalizeSettings } from "../src/settings";
import { Sandbox, git, hasSubtree, makeRunner, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A vault (optionally nested in a bigger repository, or with no repository) and a ready context. */
async function world(opts: { subdir?: string; noParent?: boolean } = {}) {
  sb = new Sandbox();
  let root: string, vault: string;
  if (opts.noParent) {
    root = vault = sb.path("plain-vault");
    write(join(vault, "Home.md"), "h\n");
  } else ({ root, vault } = sb.parent({ vaultSubdir: opts.subdir }));
  const runner = makeRunner();
  const env = await detectEnvironment({ runner, vaultAbs: vault });
  const settings = normalizeSettings({});
  const queue = new RepoQueue();
  const ctx: PlanContext = {
    runner, queue, env, settings,
    guard: env.parent.model ? new ParentGuard({ runner, queue, repoRoot: env.parent.model.repoRoot, lockWaitMs: 20 }) : undefined,
    model: env.parent.model ?? { vaultAbs: vault, repoRoot: vault, offset: "" },
    registry: new FolderRegistry(settings, async () => undefined),
    archiveRoot: sb.path("archives"), archived: new Set(), archives: [],
  };
  const remote = sb.remote();
  const agent = sb.seeded(remote, "agent", { "a.md": "base\n" });
  /** Plans and runs a setup, returning the report. */
  const run = async (spec: SetupSpec): Promise<PlanReport> => {
    const facts = await gatherSetupFacts(ctx, spec);
    return executePlan(planSetup(spec, facts, ctx), ctx, { confirm: async () => true });
  };
  return { root, vault, ctx, remote, agent, run, settings };
}

/** What an obsidian-git sweep would do: `add -A` then commit, then list what that commit recorded. */
function sweep(root: string): string[] {
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", "backup");
  return git(root, "ls-tree", "-r", "--name-only", "HEAD").split("\n");
}

describe("independent mode (7.1, 10.6)", () => {
  it.each(["new", "existing", "url"] as const)("source %s: no vault commit, folder excluded, a backup sweep skips it", async (source) => {
    const w = await world();
    const dir = join(w.vault, "Agent");
    if (source === "new") write(join(dir, "n.md"), "n\n");
    if (source === "existing") git(w.vault, "clone", "-q", w.remote, dir);
    const before = git(w.root, "rev-parse", "HEAD");
    const r = await w.run({ mode: "independent", source, path: "Agent", url: source === "new" ? undefined : w.remote, initialCommit: true });
    expect(r.status).toBe("done");
    expect(git(w.root, "rev-parse", "HEAD")).toBe(before);
    expect(existsSync(join(dir, ".git"))).toBe(true);
    expect(w.settings.folders[0]).toMatchObject({ path: "Agent", mode: "independent", exclude: { file: "info-exclude", line: "/Agent/" } });
    expect(git(w.root, "status", "--porcelain", "--ignored")).toContain("!! Agent/");
    expect(sweep(w.root).filter((f) => f.startsWith("Agent"))).toEqual([]);
    expect(git(w.root, "ls-files", "-s", "--", "Agent")).toBe("");
  });

  it("new repository with an initial commit commits inside the folder only", async () => {
    const w = await world();
    write(join(w.vault, "Agent", "n.md"), "n\n");
    await w.run({ mode: "independent", source: "new", path: "Agent", initialCommit: true });
    expect(git(join(w.vault, "Agent"), "log", "--format=%s")).toBe("Initial commit");
  });

  it("a URL source with a non-empty folder keeps every existing file and shows differences as changes", async () => {
    const w = await world();
    const dir = join(w.vault, "Agent");
    write(join(dir, "a.md"), "my version\n");
    write(join(dir, "extra.md"), "extra\n");
    const r = await w.run({ mode: "independent", source: "url", path: "Agent", url: w.remote });
    expect(r.status).toBe("done");
    expect(readFileSync(join(dir, "a.md"), "utf8").replace(/\r/g, "")).toBe("my version\n");
    expect(readFileSync(join(dir, "extra.md"), "utf8").replace(/\r/g, "")).toBe("extra\n");
    const status = git(dir, "status", "--porcelain");
    expect(status).toContain("M a.md");
    expect(status).toContain("?? extra.md");
  });

  it("removes a tracked folder from the vault index only after confirmation, and keeps the files", async () => {
    const w = await world();
    const dir = join(w.vault, "Agent");
    git(w.vault, "clone", "-q", w.remote, dir);
    rmGit(dir);
    git(w.root, "add", "-A");
    git(w.root, "commit", "-q", "-m", "track agent files");
    const spec: SetupSpec = { mode: "independent", source: "new", path: "Agent" };
    const blocked = await w.run(spec);
    expect(blocked.status).toBe("blocked");
    expect(git(w.root, "ls-files", "--", "Agent")).toContain("Agent/a.md");
    const ok = await w.run({ ...spec, removeFromIndex: true });
    expect(ok.status).toBe("done");
    expect(git(w.root, "ls-files", "--", "Agent")).toBe("");
    expect(existsSync(join(dir, "a.md"))).toBe(true);
  });

  it("does not add an exclude line when a .gitignore rule already hides the folder", async () => {
    const w = await world();
    writeFileSync(join(w.root, ".gitignore"), "Agent/\n");
    write(join(w.vault, "Agent", "n.md"), "n\n");
    const r = await w.run({ mode: "independent", source: "new", path: "Agent" });
    expect(r.status).toBe("done");
    expect(existsSync(join(w.root, ".git", "info", "exclude")) ? readFileSync(join(w.root, ".git", "info", "exclude"), "utf8") : "").not.toContain("/Agent/");
    expect(w.settings.folders[0]?.exclude).toBeUndefined();
  });

  it("works when the repository is above the vault (offset paths)", async () => {
    const w = await world({ subdir: "Vault" });
    write(join(w.vault, "Agent", "n.md"), "n\n");
    const r = await w.run({ mode: "independent", source: "new", path: "Agent" });
    expect(r.status).toBe("done");
    expect(readFileSync(join(w.root, ".git", "info", "exclude"), "utf8")).toContain("/Vault/Agent/");
    expect(sweep(w.root).filter((f) => f.includes("Agent"))).toEqual([]);
  });
});

describe("no vault repository (7.5)", () => {
  it("is blocked until the user chooses to initialize one, then works", async () => {
    const w = await world({ noParent: true });
    write(join(w.vault, "Agent", "n.md"), "n\n");
    const blocked = await w.run({ mode: "independent", source: "new", path: "Agent" });
    expect(blocked.status).toBe("blocked");
    expect(existsSync(join(w.vault, ".git"))).toBe(false);
    const ok = await w.run({ mode: "independent", source: "new", path: "Agent", initParent: true });
    expect(ok.status).toBe("done");
    expect(sweep(w.vault).filter((f) => f.startsWith("Agent"))).toEqual([]);
    expect(git(w.vault, "ls-tree", "-r", "--name-only", "HEAD")).toContain("Home.md");
  });
});

describe("submodule mode (7.4)", () => {
  it("new: adopts the folder, absorbs its git data, and a sweep records only the pointer", async () => {
    const w = await world();
    const dir = join(w.vault, "Agent");
    write(join(dir, "n.md"), "n\n");
    const empty = sb!.remote("empty.git");
    const r = await w.run({ mode: "submodule", source: "new", path: "Agent", url: empty, pushFirst: true, commitParent: true });
    expect(r.status).toBe("done");
    expect(git(w.root, "submodule", "status")).toMatch(/Agent/);
    expect(readFileSync(join(dir, ".git"), "utf8")).toMatch(/^gitdir:/);
    expect(git(w.root, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([".gitmodules", "Agent"]);
    expect(git(empty, "log", "-1", "--format=%s", "main")).toBe("Initial commit");
    expect(readFileSync(join(dir, "n.md"), "utf8").replace(/\r/g, "")).toBe("n\n");
  });

  it("existing: reads origin and registers it without a vault commit unless asked", async () => {
    const w = await world();
    git(w.vault, "clone", "-q", w.remote, join(w.vault, "Agent"));
    const before = git(w.root, "rev-parse", "HEAD");
    const r = await w.run({ mode: "submodule", source: "existing", path: "Agent" });
    expect(r.status).toBe("done");
    expect(git(w.root, "rev-parse", "HEAD")).toBe(before);
    expect(git(w.root, "diff", "--cached", "--name-only").split("\n").sort()).toEqual([".gitmodules", "Agent"]);
    expect(w.settings.folders[0]?.mode).toBe("submodule");
  });

  it("url: clones into a missing folder, and stops when the folder has files", async () => {
    const w = await world();
    const r = await w.run({ mode: "submodule", source: "url", path: "Agent", url: w.remote });
    expect(r.status).toBe("done");
    expect(existsSync(join(w.vault, "Agent", "a.md"))).toBe(true);
    const w2 = await world();
    write(join(w2.vault, "Other", "x.md"), "x\n");
    expect((await w2.run({ mode: "submodule", source: "url", path: "Other", url: w2.remote })).status).toBe("blocked");
  });

  it("a submodule without a remote address is refused with the reason", async () => {
    const w = await world();
    write(join(w.vault, "Agent", "n.md"), "n\n");
    const r = await w.run({ mode: "submodule", source: "new", path: "Agent" });
    expect(r.status).toBe("blocked");
    expect(r.preflight.find((p) => !p.ok)?.message).toMatch(/needs a remote address/);
  });
});

describe.skipIf(!hasSubtree)("subtree mode (7.4)", () => {
  it("new: stages and commits only the folder, leaving other staged files staged", async () => {
    const w = await world();
    write(join(w.vault, "Other.md"), "o\n");
    git(w.root, "add", "Other.md");
    write(join(w.vault, "Agent", "n.md"), "n\n");
    const r = await w.run({ mode: "subtree", source: "new", path: "Agent", url: w.remote, branch: "main" });
    expect(r.status).toBe("done");
    expect(git(w.root, "show", "--name-only", "--format=", "HEAD")).toBe("Agent/n.md");
    expect(git(w.root, "diff", "--cached", "--name-only")).toBe("Other.md");
    expect(w.settings.folders[0]?.subtree).toEqual({ remote: w.remote, branch: "main", squash: true });
  });

  it("existing: archives the repository, then adds the remote as a subtree in one vault commit", async () => {
    const w = await world();
    const dir = join(w.vault, "Agent");
    git(w.vault, "clone", "-q", w.remote, dir);
    const r = await w.run({ mode: "subtree", source: "existing", path: "Agent" });
    expect(r.status).toBe("done");
    expect(r.archives).toHaveLength(1);
    expect(existsSync(join(r.archives[0]!.path, ".git"))).toBe(true);
    expect(existsSync(join(dir, ".git"))).toBe(false);
    expect(readFileSync(join(dir, "a.md"), "utf8").replace(/\r/g, "")).toBe("base\n");
    expect(git(w.root, "log", "-1", "--format=%s")).toBe("Add Agent as a subtree");
  });

  it("url: adds a missing folder directly; a dirty vault repository blocks with the reason", async () => {
    const w = await world();
    const r = await w.run({ mode: "subtree", source: "url", path: "Agent", url: w.remote });
    expect(r.status).toBe("done");
    expect(existsSync(join(w.vault, "Agent", "a.md"))).toBe(true);
    const w2 = await world();
    writeFileSync(join(w2.vault, "Home.md"), "dirty\n");
    const blocked = await w2.run({ mode: "subtree", source: "url", path: "Agent", url: w2.remote });
    expect(blocked.status).toBe("blocked");
    expect(blocked.preflight.find((p) => !p.ok)?.message).toMatch(/clean vault repository/);
    expect(existsSync(join(w2.vault, "Agent"))).toBe(false);
  });
});

describe("plans are honest (7.7)", () => {
  it("every step lists its commands, and nothing outside the folder is staged by setup", async () => {
    const w = await world();
    write(join(w.vault, "Agent", "n.md"), "n\n");
    appendFileSync(join(w.root, ".git", "info", "exclude"), "");
    const spec: SetupSpec = { mode: "independent", source: "new", path: "Agent" };
    const plan = planSetup(spec, await gatherSetupFacts(w.ctx, spec), w.ctx);
    expect(plan.steps.map((s) => s.id)).toEqual(["nested-init", "exclude", "register"]);
    expect(plan.steps[0]!.commands[0]).toBe("git init");
    expect(git(w.root, "status", "--porcelain")).toBe("?? Agent/");
  });
});

/** Removes a nested `.git` so the folder's files can be tracked by the vault repository. */
function rmGit(dir: string): void {
  rmSync(join(dir, ".git"), { recursive: true, force: true });
}

describe("adopting a folder that is already set up", () => {
  it("submodule: lists it without any change to the vault repository", async () => {
    const w = await world();
    git(w.root, "submodule", "add", "-q", w.remote, "Agent");
    git(w.root, "commit", "-q", "-m", "existing submodule");
    const head = git(w.root, "rev-parse", "HEAD");
    const before = git(w.root, "status", "--porcelain");
    const r = await w.run({ mode: "submodule", source: "adopt", path: "Agent" });
    expect(r.status).toBe("done");
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(git(w.root, "status", "--porcelain")).toBe(before);
    expect(w.settings.folders).toMatchObject([{ path: "Agent", mode: "submodule" }]);
    expect(w.ctx.runner.log.forTarget("parent").every((e) => !["commit", "add", "rm", "submodule"].includes(e.args.find((a) => !a.startsWith("-") && a !== "core.quotepath=false") ?? ""))).toBe(true);
  });

  it("submodule: refuses a folder that is not one", async () => {
    const w = await world();
    write(join(w.vault, "Plain", "p.md"), "p\n");
    const r = await w.run({ mode: "submodule", source: "adopt", path: "Plain" });
    expect(r.status).toBe("blocked");
    expect(w.settings.folders).toHaveLength(0);
  });

  it.skipIf(!hasSubtree)("subtree: records the remote and branch and changes nothing in Git", async () => {
    const w = await world();
    git(w.root, "subtree", "add", "--prefix=Agent", w.remote, "main", "--squash", "-m", "existing subtree");
    const head = git(w.root, "rev-parse", "HEAD");
    const r = await w.run({ mode: "subtree", source: "adopt", path: "Agent", url: w.remote, branch: "main" });
    expect(r.status).toBe("done");
    expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    expect(w.settings.folders[0]?.subtree).toEqual({ remote: w.remote, branch: "main", squash: true });
  });

  it("subtree: needs a remote, and ordinary untracked folders are refused", async () => {
    const w = await world();
    write(join(w.vault, "Notes", "n.md"), "n\n");
    git(w.root, "add", "Notes/n.md");
    git(w.root, "commit", "-q", "-m", "tracked files");
    expect((await w.run({ mode: "subtree", source: "adopt", path: "Notes" })).status).toBe("blocked");
    write(join(w.vault, "Loose", "l.md"), "l\n");
    expect((await w.run({ mode: "subtree", source: "adopt", path: "Loose", url: w.remote })).status).toBe("blocked");
  });
});
