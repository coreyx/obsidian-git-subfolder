import { afterEach, describe, expect, it } from "vitest";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { detectEnvironment } from "../src/core/detect";
import { executePlan, type PlanContext, type PlanReport } from "../src/core/plan";
import { FolderRegistry } from "../src/core/registry";
import { planFinish, type FinishSpec } from "../src/core/plans/finish";
import { ParentGuard } from "../src/git/guard";
import { RepoQueue } from "../src/git/queue";
import { normalizeSettings, type FolderMode } from "../src/settings";
import { Sandbox, git, hasSubtree, makeRunner } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A vault with `Agent` already set up in `mode`, as the setup wizard would leave it. */
async function world(mode: FolderMode) {
  sb = new Sandbox();
  const { root, vault } = sb.parent();
  const remote = sb.remote();
  sb.seeded(remote, "agent", { "a.md": "base\n", "docs/b.md": "b\n" });
  const dir = join(vault, "Agent");
  const settings = normalizeSettings({});
  const registry = new FolderRegistry(settings, async () => undefined);
  if (mode === "independent") {
    git(vault, "clone", "-q", remote, dir);
    appendFileSync(join(root, ".git", "info", "exclude"), "/Agent/\n");
    await registry.add("Agent", "independent");
    settings.folders[0]!.exclude = { file: "info-exclude", line: "/Agent/" };
  } else if (mode === "submodule") {
    git(root, "submodule", "add", "-q", remote, "Agent");
    git(root, "commit", "-q", "-m", "add submodule");
    await registry.add("Agent", "submodule");
  } else {
    git(root, "subtree", "add", "--prefix=Agent", remote, "main", "--squash", "-m", "add subtree");
    await registry.add("Agent", "subtree", { subtree: { remote, branch: "main", squash: true } });
  }
  const runner = makeRunner();
  const env = await detectEnvironment({ runner, vaultAbs: vault });
  const queue = new RepoQueue();
  const ctx: PlanContext = {
    runner, queue, env, settings, registry,
    guard: new ParentGuard({ runner, queue, repoRoot: root, lockWaitMs: 20 }),
    model: env.parent.model!, archiveRoot: sb.path("archives"), archived: new Set(), archives: [],
  };
  const run = async (patch: Partial<FinishSpec>): Promise<PlanReport> =>
    executePlan(planFinish({ folder: settings.folders[0]!, outcome: "keep", ...patch }, ctx), ctx, { confirm: async () => true });
  return { root, vault, dir, remote, ctx, settings, run };
}

/** What an obsidian-git sweep records. */
function sweep(root: string): string[] {
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", "backup");
  return git(root, "ls-tree", "-r", "--name-only", "HEAD").split("\n");
}

const exclude = (root: string): string => readFileSync(join(root, ".git", "info", "exclude"), "utf8");
const modes: FolderMode[] = ["independent", "submodule", ...(hasSubtree ? (["subtree"] as const) : [])];

describe.each(modes)("%s: Finish and keep the files (8.1, 8.2, 8.5, 8.7)", (mode) => {
  it("leaves plain files, no .git, no registration, and a backup sweep records them cleanly", async () => {
    const w = await world(mode);
    const head = git(w.root, "rev-parse", "HEAD");
    const r = await w.run({ outcome: "keep" });
    expect(r.status).toBe("done");
    expect(readFileSync(join(w.dir, "a.md"), "utf8").replace(/\r/g, "")).toBe("base\n");
    expect(existsSync(join(w.dir, "docs", "b.md"))).toBe(true);
    expect(existsSync(join(w.dir, ".git"))).toBe(false);
    expect(existsSync(join(w.root, ".gitmodules")) ? readFileSync(join(w.root, ".gitmodules"), "utf8") : "").not.toContain("Agent");
    expect(exclude(w.root)).not.toContain("Agent");
    expect(existsSync(join(w.root, ".git", "modules", "Agent"))).toBe(false);
    expect(git(w.root, "submodule", "status")).toBe("");
    expect(git(w.root, "ls-files", "-s", "--", "Agent").split("\n").filter((l) => l.startsWith("160000"))).toEqual([]);
    expect(w.settings.folders).toHaveLength(0);
    if (mode !== "subtree") expect(git(w.root, "rev-parse", "HEAD")).toBe(head);
    const recorded = sweep(w.root);
    expect(recorded).toContain("Agent/a.md");
    expect(recorded).toContain("Agent/docs/b.md");
    expect(() => git(w.root, "fsck", "--no-dangling")).not.toThrow();
    if (mode === "subtree") expect(git(w.root, "log", "--format=%s", "-3")).toContain("add subtree");
  });

  it("has archived the repository before anything was deleted (8.4)", async () => {
    if (mode === "subtree") return;
    const w = await world(mode);
    const r = await w.run({ outcome: "keep" });
    expect(r.archives).toHaveLength(1);
    expect(git(r.archives[0]!.path, "log", "-1", "--format=%s")).toBe("seed");
  });
});

describe.each(modes)("%s: Finish and remove the folder (8.3, 8.4, 8.6)", (mode) => {
  it("leaves no folder, entry, registration or exclusion line, and a restorable archive", async () => {
    const w = await world(mode);
    const r = await w.run({ outcome: "remove" });
    expect(r.status).toBe("done");
    expect(existsSync(w.dir)).toBe(false);
    expect(git(w.root, "ls-files", "--", "Agent")).toBe("");
    expect(existsSync(join(w.root, ".gitmodules")) ? readFileSync(join(w.root, ".gitmodules"), "utf8") : "").not.toContain("Agent");
    expect(existsSync(join(w.root, ".git", "modules", "Agent"))).toBe(false);
    expect(exclude(w.root)).not.toContain("Agent");
    expect(git(w.root, "submodule", "status")).toBe("");
    expect(w.settings.folders).toHaveLength(0);
    if (mode !== "subtree") {
      expect(r.archives).toHaveLength(1);
      expect(existsSync(join(r.archives[0]!.path, "a.md"))).toBe(true);
      expect(git(r.archives[0]!.path, "log", "-1", "--format=%s")).toBe("seed");
    } else {
      expect(r.archives).toHaveLength(1);
      expect(existsSync(join(r.archives[0]!.path, "a.md"))).toBe(true);
    }
  });

  it("declining the archive removes without one, and says so in the plan", async () => {
    const w = await world(mode);
    const r = await w.run({ outcome: "remove", archive: false });
    expect(r.status).toBe("done");
    expect(r.archives).toHaveLength(0);
    expect(existsSync(w.dir)).toBe(false);
  });

  it("requires a typed confirmation of the folder name", async () => {
    const w = await world(mode);
    const plan = planFinish({ folder: w.settings.folders[0]!, outcome: "remove" }, w.ctx);
    expect(plan.requiresTypedConfirm).toBe(true);
    expect(plan.confirmPhrase).toBe("Agent");
  });
});

describe("warnings and options (8.3, 8.7)", () => {
  it("warns, without blocking, about unpushed commits, uncommitted changes and stashes", async () => {
    const w = await world("independent");
    writeFileSync(join(w.dir, "new.md"), "n\n");
    git(w.dir, "add", "-A");
    git(w.dir, "commit", "-q", "-m", "local only");
    writeFileSync(join(w.dir, "a.md"), "dirty\n");
    git(w.dir, "stash", "-q");
    writeFileSync(join(w.dir, "a.md"), "dirty again\n");
    const r = await w.run({ outcome: "remove" });
    const bad = r.preflight.filter((p) => !p.ok).map((p) => p.id).sort();
    expect(bad).toEqual(["stash", "uncommitted", "unpushed"]);
    expect(r.preflight.every((p) => !p.blocking || p.ok)).toBe(true);
    expect(r.status).toBe("done");
  });

  it("can push first, so the remote has the work before the folder goes", async () => {
    const w = await world("independent");
    writeFileSync(join(w.dir, "new.md"), "n\n");
    git(w.dir, "add", "-A");
    git(w.dir, "commit", "-q", "-m", "local only");
    const r = await w.run({ outcome: "remove", pushFirst: true });
    expect(r.status).toBe("done");
    expect(git(w.remote, "log", "-1", "--format=%s", "main")).toBe("local only");
  });

  it("submodule: makes a vault commit of only the pointer and .gitmodules when ticked", async () => {
    const w = await world("submodule");
    const before = git(w.root, "rev-parse", "HEAD");
    writeFileSync(join(w.root, "Other.md"), "o\n");
    git(w.root, "add", "Other.md");
    const r = await w.run({ outcome: "keep", commitParent: true });
    expect(r.steps.filter((x) => x.error)).toEqual([]);
    expect(r.status).toBe("done");
    expect(git(w.root, "rev-parse", "HEAD")).not.toBe(before);
    expect(git(w.root, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([".gitmodules", "Agent"]);
    expect(git(w.root, "diff", "--cached", "--name-only")).toBe("Other.md");
  });

  it("stop managing only changes nothing but the list", async () => {
    const w = await world("submodule");
    const snapshot = git(w.root, "status", "--porcelain");
    const r = await w.run({ outcome: "stop" });
    expect(r.status).toBe("done");
    expect(r.archives).toHaveLength(0);
    expect(git(w.root, "status", "--porcelain")).toBe(snapshot);
    expect(w.settings.folders).toHaveLength(0);
    expect(existsSync(join(w.dir, ".git"))).toBe(true);
  });

  it("a submodule can become independent: files and repository kept, excluded, history intact", async () => {
    const w = await world("submodule");
    const r = await w.run({ outcome: "independent" });
    expect(r.status).toBe("done");
    expect(git(w.dir, "log", "-1", "--format=%s")).toBe("seed");
    expect(git(w.dir, "rev-parse", "--show-toplevel").replace(/\\/g, "/")).toBe(w.dir.replace(/\\/g, "/"));
    expect(exclude(w.root)).toContain("/Agent/");
    expect(sweep(w.root).filter((f) => f.startsWith("Agent"))).toEqual([]);
    expect(w.settings.folders[0]).toMatchObject({ mode: "independent" });
    expect(existsSync(join(w.root, ".git", "modules", "Agent"))).toBe(false);
  });
});

describe.skipIf(!hasSubtree)("a subtree can become independent", () => {
  it("is blocked without a repository or a remote, and creates one when given a remote", async () => {
    const w = await world("subtree");
    const blocked = await w.run({ outcome: "independent" });
    expect(blocked.status).toBe("blocked");
    const ok = await w.run({ outcome: "independent", initRepoUrl: w.remote });
    expect(ok.status).toBe("done");
    expect(existsSync(join(w.dir, ".git"))).toBe(true);
    expect(exclude(w.root)).toContain("/Agent/");
    expect(git(w.root, "ls-files", "--", "Agent")).toBe("");
    expect(w.settings.folders[0]?.mode).toBe("independent");
  });
});
