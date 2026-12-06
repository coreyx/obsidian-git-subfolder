import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyFolder } from "../src/core/classify";
import { detectEnvironment } from "../src/core/detect";
import { executePlan, type PlanContext } from "../src/core/plan";
import { planRepair } from "../src/core/plans/repair";
import { FolderRegistry } from "../src/core/registry";
import { ParentGuard } from "../src/git/guard";
import { RepoQueue } from "../src/git/queue";
import { normalizeSettings } from "../src/settings";
import { Sandbox, git, makeRunner } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A vault with a nested repository at `Agent` that nothing keeps out of the vault repository. */
async function world() {
  sb = new Sandbox();
  const { root, vault } = sb.parent();
  const remote = sb.remote();
  sb.seeded(remote, "agent", { "a.md": "base\n" });
  const dir = join(vault, "Agent");
  git(vault, "clone", "-q", remote, dir);
  const runner = makeRunner();
  const env = await detectEnvironment({ runner, vaultAbs: vault });
  const settings = normalizeSettings({});
  const queue = new RepoQueue();
  const guard = new ParentGuard({ runner, queue, repoRoot: root, lockWaitMs: 20 });
  const ctx: PlanContext = { runner, queue, env, settings, guard, model: env.parent.model!, registry: new FolderRegistry(settings, async () => undefined), archiveRoot: sb.path("archives"), archived: new Set(), archives: [] };
  const kind = async (): Promise<string> => (await classifyFolder({ runner, env, guard, vaultRel: "Agent", registeredSubtree: false })).kind;
  const repair = async () => executePlan(await planRepair(ctx, { path: "Agent" }), ctx, { confirm: async () => true });
  return { root, dir, ctx, settings, kind, repair };
}

/** The parts of a repository a repair must not change. */
const nestedState = (dir: string): string[] => [git(dir, "rev-parse", "HEAD"), git(dir, "status", "--porcelain"), readFileSync(join(dir, ".git", "config"), "utf8")];

describe("exposed repository (9.6)", () => {
  it("is detected, the one-click fix excludes it, and add -A then leaves it out", async () => {
    const w = await world();
    expect(await w.kind()).toBe("exposed");
    const before = nestedState(w.dir);
    const r = await w.repair();
    expect(r.status).toBe("done");
    expect(await w.kind()).toBe("independent");
    expect(nestedState(w.dir)).toEqual(before);
    git(w.root, "add", "-A");
    expect(git(w.root, "ls-files", "--", "Agent")).toBe("");
    expect(git(w.root, "diff", "--cached", "--name-only")).toBe("");
    expect(w.settings.folders[0]).toMatchObject({ path: "Agent", mode: "independent" });
  });
});

describe("gitlink without .gitmodules (9.7)", () => {
  it("staged: the repair removes the index entry and leaves the nested repository untouched", async () => {
    const w = await world();
    git(w.root, "add", "-A");
    expect(git(w.root, "ls-files", "-s", "--", "Agent")).toMatch(/^160000/);
    expect(await w.kind()).toBe("broken-gitlink");
    const before = nestedState(w.dir);
    const r = await w.repair();
    expect(r.steps.filter((x) => x.error)).toEqual([]);
    expect(r.status).toBe("done");
    expect(git(w.root, "ls-files", "--", "Agent")).toBe("");
    expect(nestedState(w.dir)).toEqual(before);
    expect(existsSync(join(w.dir, "a.md"))).toBe(true);
    git(w.root, "add", "-A");
    expect(git(w.root, "ls-files", "--", "Agent")).toBe("");
  });

  it("committed: the repair stages the removal, and a following sweep records it", async () => {
    const w = await world();
    git(w.root, "add", "-A");
    git(w.root, "commit", "-q", "-m", "oops, embedded repo");
    const r = await w.repair();
    expect(r.status).toBe("done");
    expect(git(w.root, "diff", "--cached", "--name-only")).toBe("Agent");
    git(w.root, "commit", "-q", "-m", "backup");
    expect(git(w.root, "ls-tree", "-r", "--name-only", "HEAD")).not.toContain("Agent");
  });

  it("a folder already listed in the plugin is updated, not duplicated", async () => {
    const w = await world();
    const f = await w.ctx.registry.add("Agent", "submodule");
    const r = await executePlan(await planRepair(w.ctx, { path: "Agent", existing: f }), w.ctx, { confirm: async () => true });
    expect(r.status).toBe("done");
    expect(w.settings.folders).toHaveLength(1);
    expect(w.settings.folders[0]).toMatchObject({ mode: "independent", exclude: { line: "/Agent/" } });
  });
});
