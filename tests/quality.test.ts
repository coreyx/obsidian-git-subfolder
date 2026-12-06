import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { detectEnvironment } from "../src/core/detect";
import { executePlan, type PlanContext } from "../src/core/plan";
import { FolderRegistry } from "../src/core/registry";
import { gatherSetupFacts, planSetup } from "../src/core/plans/setup";
import { planFinish } from "../src/core/plans/finish";
import { ParentGuard } from "../src/git/guard";
import { RepoQueue } from "../src/git/queue";
import { normalizeSettings } from "../src/settings";
import { Sandbox, git, makeRunner } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** The user's real global Git configuration, read without the test isolation. */
function realGlobalConfig(): string {
  try {
    return execFileSync("git", ["config", "--global", "--list"], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: undefined } });
  } catch {
    return "";
  }
}

describe("performance (12.1)", () => {
  it("reads status of a vault with several thousand files quickly, without blocking the event loop", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent();
    for (let d = 0; d < 30; d++) {
      const dir = join(vault, `folder-${d}`);
      mkdirSync(dir, { recursive: true });
      for (let f = 0; f < 100; f++) writeFileSync(join(dir, `note-${f}.md`), `note ${d}/${f}\n`);
    }
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "many notes");
    writeFileSync(join(vault, "folder-1", "note-1.md"), "changed\n");
    const guard = new ParentGuard({ runner: makeRunner(), queue: new RepoQueue(), repoRoot: root });
    // The event loop must keep ticking while Git runs in a child process.
    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    const started = Date.now();
    const out = await guard.status("folder-1");
    const ms = Date.now() - started;
    clearInterval(timer);
    expect(out).toContain("note-1.md");
    expect(ms).toBeLessThan(5000);
    expect(ticks).toBeGreaterThanOrEqual(Math.min(5, Math.floor(ms / 100)));
  }, 120000);
});

describe("paths and global config (12.2, 9.5)", () => {
  it("sets up and finishes a folder whose path has spaces and non-ASCII characters, leaving global Git config alone", async () => {
    const before = realGlobalConfig();
    sb = new Sandbox();
    const { root, vault } = sb.parent({ vaultSubdir: "My Vault é" });
    const remote = sb.remote();
    sb.seeded(remote, "agent", { "a.md": "base\n" });
    const runner = makeRunner();
    const env = await detectEnvironment({ runner, vaultAbs: vault });
    const settings = normalizeSettings({});
    const queue = new RepoQueue();
    const ctx: PlanContext = {
      runner, queue, env, settings, guard: new ParentGuard({ runner, queue, repoRoot: root, lockWaitMs: 20 }), model: env.parent.model!,
      registry: new FolderRegistry(settings, async () => undefined), archiveRoot: sb.path("archives"), archived: new Set(), archives: [],
    };
    for (const mode of ["independent", "submodule"] as const) {
      const spec = { mode, source: "url" as const, path: `Agent Notes ${mode} é`, url: remote };
      const setup = await executePlan(planSetup(spec, await gatherSetupFacts(ctx, spec), ctx), ctx, { confirm: async () => true });
      expect(setup.status).toBe("done");
      const folder = settings.folders.find((f) => f.path === spec.path)!;
      const fin = await executePlan(planFinish({ folder, outcome: "keep" }, ctx), ctx, { confirm: async () => true });
      expect(fin.status).toBe("done");
    }
    expect(realGlobalConfig()).toBe(before);
    // No command the plugin ran on the vault repository was one of the forbidden verbs.
    const verbs = runner.log.forTarget("parent").map((e) => e.args.filter((a) => !a.startsWith("-") && a !== "core.quotepath=false")[0]);
    expect(verbs.filter((v) => ["reset", "clean", "stash", "checkout", "rebase"].includes(v ?? ""))).toEqual([]);
    expect(runner.log.forTarget("parent").some((e) => e.args.includes("-A") || e.args.includes("--all"))).toBe(false);
  });
});
