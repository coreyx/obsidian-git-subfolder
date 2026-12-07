import { afterEach, describe, expect, it } from "vitest";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { detectEnvironment } from "../src/core/detect";
import { FolderRegistry } from "../src/core/registry";
import { FolderStore } from "../src/core/store";
import { CommandLog } from "../src/git/log";
import { RepoQueue } from "../src/git/queue";
import { GitRunner } from "../src/git/runner";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/settings";
import { Sandbox, git, isolatedEnv } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => { sb?.cleanup(); sb = undefined; });

/** A vault whose repository ignores `count` independent folders, each a clone of one remote. */
async function manyFolders(count: number, maxParallel: number) {
  sb = new Sandbox();
  const { root, vault } = sb.parent();
  const remote = sb.remote("shared.git");
  sb.seeded(remote, "shared-agent", { "README.md": "seed\n" });
  const settings = normalizeSettings({ ...DEFAULT_SETTINGS, folders: [] });
  const registry = new FolderRegistry(settings, async () => undefined);
  const runner = new GitRunner({ gitPath: "git", log: new CommandLog(), baseEnv: isolatedEnv, maxParallel });
  const env = await detectEnvironment({ runner, vaultAbs: vault });
  const store = new FolderStore({ runner, queue: new RepoQueue(), getEnv: () => env, settings, registry, lockWaitMs: 20, fetchJitterMs: 0, scheduler: { setInterval: () => 1, clearInterval: () => undefined } });
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const name = `project-${String(i).padStart(3, "0")}`;
    git(sb.root, "clone", "-q", remote, join(vault, name));
    appendFileSync(join(root, ".git", "info", "exclude"), `/${name}/\n`);
    ids.push((await registry.add(name, "independent")).id);
  }
  return { store, runner, ids };
}

/** Samples how many Git processes run at once while `work` runs. */
async function measure(runner: GitRunner, work: () => Promise<unknown>): Promise<{ ms: number; peak: number }> {
  let peak = 0;
  const timer = setInterval(() => { peak = Math.max(peak, runner.activeCount); }, 1);
  const t0 = performance.now();
  await work();
  clearInterval(timer);
  return { ms: Math.round(performance.now() - t0), peak };
}

describe("many folders (scale-and-archive TASK-6)", () => {
  it("never runs more Git commands at once than the limit while reading every folder", async () => {
    const v = await manyFolders(12, 3);
    const m = await measure(v.runner, () => v.store.refresh());
    expect(m.peak).toBeLessThanOrEqual(3);
    expect(v.store.all()).toHaveLength(12);
    expect(v.store.all().every((s) => !s.error)).toBe(true);
  }, 120_000);

  it("reads one folder, not all of them, when one folder changed", async () => {
    const v = await manyFolders(8, 6);
    await v.store.refresh();
    let commands = 0;
    const log = v.runner.log;
    const before = log.forTarget("nested").length + log.forTarget("parent").length;
    await v.store.refreshSome([v.ids[3]!]);
    commands = log.forTarget("nested").length + log.forTarget("parent").length - before;
    const perFolder = commands;
    const before2 = log.forTarget("nested").length + log.forTarget("parent").length;
    await v.store.refresh();
    const all = log.forTarget("nested").length + log.forTarget("parent").length - before2;
    expect(all).toBeGreaterThan(perFolder * 6);
  }, 120_000);

  // Run with BENCH=1 to print the numbers for the walkthrough: `BENCH=1 npx vitest run tests/scale.test.ts`.
  const bench = process.env.BENCH ? it : it.skip;
  bench.each([[50], [200]])("benchmark: %i folders, unlimited versus limited", async (count) => {
    const rows: string[] = [];
    for (const limit of [1000, 6]) {
      const v = await manyFolders(count, limit);
      const full = await measure(v.runner, () => v.store.refresh());
      const one = await measure(v.runner, () => v.store.refreshSome([v.ids[0]!]));
      const fetch = await measure(v.runner, () => v.store.fetchAll());
      rows.push(`${count} folders, limit ${limit === 1000 ? "none" : limit}: read all ${full.ms} ms (peak ${full.peak} processes), read one ${one.ms} ms, fetch all ${fetch.ms} ms (peak ${fetch.peak})`);
      sb?.cleanup();
    }
    appendFileSync(process.env.BENCH_OUT ?? "bench.txt", rows.join("\n") + "\n");
    expect(rows).toHaveLength(2);
  }, 900_000);
});
