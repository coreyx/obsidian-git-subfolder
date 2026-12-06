import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { archiveFolder, assertOutside } from "../src/core/archive";
import { detectEnvironment } from "../src/core/detect";
import { executePlan, type Plan, type PlanContext, type PlanStep } from "../src/core/plan";
import { archiveStep, emptyOrMissing, noBusyParent, parentPresent } from "../src/core/plans/common";
import { FolderRegistry } from "../src/core/registry";
import { RepoQueue } from "../src/git/queue";
import { normalizeSettings } from "../src/settings";
import { ParentGuard } from "../src/git/guard";
import { Sandbox, git, makeRunner, write } from "./fixtures";
import { writeFileSync } from "node:fs";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A context over a real vault; archives go to a folder next to the vault, outside the repository. */
async function context(opts: { noParent?: boolean } = {}) {
  sb = new Sandbox();
  const vaultDir = opts.noParent ? sb.path("plain-vault") : undefined;
  const parent = opts.noParent ? undefined : sb.parent({ vaultSubdir: "Vault" });
  const vault = parent?.vault ?? vaultDir!;
  if (!parent) write(join(vault, "Home.md"), "h\n");
  const runner = makeRunner();
  const env = await detectEnvironment({ runner, vaultAbs: vault });
  const settings = normalizeSettings({});
  const queue = new RepoQueue();
  const ctx: PlanContext = {
    runner, queue, env, settings,
    guard: env.parent.model ? new ParentGuard({ runner, queue, repoRoot: env.parent.model.repoRoot, lockWaitMs: 20 }) : undefined,
    model: env.parent.model ?? { vaultAbs: vault, repoRoot: vault, offset: "" },
    registry: new FolderRegistry(settings, async () => undefined),
    archiveRoot: sb.path("archives"),
    archived: new Set(), archives: [],
  };
  return { ctx, vault, parent, runner };
}

/** A step that records that it ran and can be told to fail. */
function step(id: string, log: string[], opts: { fail?: boolean; destructive?: boolean; protects?: string } = {}): PlanStep {
  return {
    id, title: id, target: "plugin", commands: [], effects: [], destructive: opts.destructive ?? false, protects: opts.protects,
    async run() {
      if (opts.fail) throw new Error(`${id} exploded`);
      log.push(id);
    },
  };
}
const plan = (steps: PlanStep[], extra: Partial<Plan> = {}): Plan => ({ title: "t", preflight: [], steps, requiresTypedConfirm: false, ...extra });
const yes = { confirm: async () => true };

describe("executePlan", () => {
  it("cancelling at the plan screen changes nothing (7.2)", async () => {
    const { ctx } = await context();
    const log: string[] = [];
    const r = await executePlan(plan([step("a", log), step("b", log)]), ctx, { confirm: async () => false });
    expect(r.status).toBe("cancelled");
    expect(log).toEqual([]);
    expect(r.steps.map((s) => s.status)).toEqual(["not-run", "not-run"]);
  });

  it("runs every step in order and reports done", async () => {
    const { ctx } = await context();
    const log: string[] = [];
    const seen: string[] = [];
    const r = await executePlan(plan([step("a", log), step("b", log)]), ctx, { ...yes, onStep: (s, st) => seen.push(`${s.id}:${st}`) });
    expect(r.status).toBe("done");
    expect(log).toEqual(["a", "b"]);
    expect(seen).toEqual(["a:running", "a:done", "b:running", "b:done"]);
  });

  it("a failure at step N stops there and reports done / failed / not run (7.3)", async () => {
    const { ctx } = await context();
    const log: string[] = [];
    const r = await executePlan(plan([step("a", log), step("b", log, { fail: true }), step("c", log)]), ctx, yes);
    expect(r.status).toBe("failed");
    expect(log).toEqual(["a"]);
    expect(r.steps).toEqual([
      { id: "a", title: "a", status: "done" },
      { id: "b", title: "b", status: "failed", error: "b exploded" },
      { id: "c", title: "c", status: "not-run" },
    ]);
  });

  it("a blocking preflight failure stops before the confirm screen", async () => {
    const { ctx } = await context({ noParent: true });
    const log: string[] = [];
    let asked = false;
    const r = await executePlan(plan([step("a", log)], { preflight: [parentPresent()] }), ctx, { confirm: async () => ((asked = true), true) });
    expect(r.status).toBe("blocked");
    expect(asked).toBe(false);
    expect(log).toEqual([]);
    expect(r.preflight[0]).toMatchObject({ id: "parent-present", ok: false, blocking: true });
  });

  it("a crashing preflight check counts as failed rather than crashing the run", async () => {
    const { ctx } = await context();
    const bad = { id: "x", title: "x", blocking: true, run: async () => { throw new Error("boom"); } };
    const r = await executePlan(plan([], { preflight: [bad] }), ctx, yes);
    expect(r.status).toBe("blocked");
    expect(r.preflight[0]?.message).toBe("boom");
  });

  it("refuses a destructive step that has no archive, unless archiving was declined (8.4)", async () => {
    const { ctx, vault } = await context();
    const target = join(vault, "Agent");
    const log: string[] = [];
    const r = await executePlan(plan([step("delete", log, { destructive: true, protects: target })]), ctx, yes);
    expect(r.status).toBe("failed");
    expect(r.steps[0]?.error).toMatch(/before the folder has been archived/);
    expect(log).toEqual([]);

    const declined = await executePlan(plan([step("delete", log, { destructive: true, protects: target })], { archiveDeclined: true }), ctx, yes);
    expect(declined.status).toBe("done");
  });

  it("a backup exists before any delete step runs (7.6, 8.4)", async () => {
    const { ctx, vault } = await context();
    const target = join(vault, "Agent");
    write(join(target, "n.md"), "precious\n");
    const seenAtDelete: string[] = [];
    const del: PlanStep = {
      ...step("delete", [], { destructive: true, protects: target }),
      async run(c) {
        seenAtDelete.push(...c.archives.map((a) => a.path));
        expect(c.archives[0] && existsSync(join(c.archives[0].path, "n.md"))).toBe(true);
      },
    };
    const r = await executePlan(plan([archiveStep(target, "Agent"), del]), ctx, yes);
    expect(r.status).toBe("done");
    expect(seenAtDelete).toHaveLength(1);
    expect(r.archives).toHaveLength(1);
  });

  it("stops without deleting when the archive step fails", async () => {
    const { ctx, vault } = await context();
    const missing = join(vault, "Nope");
    const log: string[] = [];
    const r = await executePlan(plan([archiveStep(missing, "Nope"), step("delete", log, { destructive: true, protects: missing })]), ctx, yes);
    expect(r.status).toBe("failed");
    expect(r.steps.map((s) => s.status)).toEqual(["failed", "not-run"]);
    expect(log).toEqual([]);
  });
});

describe("archive", () => {
  it("copies the folder and its repository outside the vault and repo", async () => {
    const { ctx, vault } = await context();
    const dir = join(vault, "Agent");
    write(join(dir, "a.md"), "a\n");
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "first");
    const a = await archiveFolder({ runner: ctx.runner, sourceAbs: dir, label: "Agent", destRoot: ctx.archiveRoot, keepOut: [ctx.model.vaultAbs, ctx.model.repoRoot] });
    expect(a.hasRepo).toBe(true);
    expect(readFileSync(join(a.path, "a.md"), "utf8").replace(/\r/g, "")).toBe("a\n");
    expect(git(a.path, "log", "-1", "--format=%s")).toBe("first");
    expect(existsSync(join(dir, "a.md"))).toBe(true);
  });

  it("turns a submodule's gitfile into a standalone repository", async () => {
    sb = new Sandbox();
    const remote = sb.remote();
    sb.seeded(remote);
    const { root, vault } = sb.parent();
    git(root, "submodule", "add", "-q", remote, "Agent");
    git(root, "commit", "-q", "-m", "sub");
    expect(readFileSync(join(vault, "Agent", ".git"), "utf8")).toMatch(/^gitdir:/);
    const runner = makeRunner();
    const a = await archiveFolder({ runner, sourceAbs: join(vault, "Agent"), label: "Agent", destRoot: sb.path("arch"), keepOut: [vault] });
    expect(a.hasRepo).toBe(true);
    expect(existsSync(join(a.path, ".git", "HEAD"))).toBe(true);
    expect(git(a.path, "log", "-1", "--format=%s")).toBe("seed");
    expect(git(a.path, "rev-parse", "--show-toplevel").replace(/\\/g, "/")).toBe(a.path.replace(/\\/g, "/"));
  });

  it("archives a plain folder without a repository", async () => {
    const { ctx, vault } = await context();
    write(join(vault, "Plain", "p.md"), "p\n");
    const a = await archiveFolder({ runner: ctx.runner, sourceAbs: join(vault, "Plain"), label: "Plain", destRoot: ctx.archiveRoot, keepOut: [ctx.model.vaultAbs] });
    expect(a.hasRepo).toBe(false);
    expect(existsSync(join(a.path, "p.md"))).toBe(true);
  });

  it("refuses a destination inside the vault or repository", async () => {
    const { ctx, vault } = await context();
    expect(() => assertOutside(join(vault, "archives"), [ctx.model.vaultAbs])).toThrow(/outside it/);
    expect(() => assertOutside(join(ctx.model.repoRoot, "x"), [ctx.model.repoRoot])).toThrow();
    expect(() => assertOutside(ctx.archiveRoot, [ctx.model.vaultAbs, ctx.model.repoRoot])).not.toThrow();
    write(join(vault, "A", "a.md"), "a\n");
    await expect(archiveFolder({ runner: ctx.runner, sourceAbs: join(vault, "A"), label: "A", destRoot: join(vault, "inside"), keepOut: [ctx.model.vaultAbs] })).rejects.toThrow();
  });
});

describe("common preflight checks", () => {
  it("noBusyParent blocks on a lock and passes otherwise", async () => {
    const { ctx, parent } = await context();
    expect((await noBusyParent().run(ctx)).ok).toBe(true);
    writeFileSync(join(parent!.root, ".git", "index.lock"), "");
    const r = await noBusyParent().run(ctx);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("index.lock");
  });

  it("emptyOrMissing accepts an empty or absent folder and rejects one with files", async () => {
    const { ctx, vault } = await context();
    expect((await emptyOrMissing(join(vault, "Absent")).run(ctx)).ok).toBe(true);
    write(join(vault, "Full", "f.md"), "f\n");
    expect((await emptyOrMissing(join(vault, "Full")).run(ctx)).ok).toBe(false);
  });
});
