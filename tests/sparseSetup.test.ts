import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { detectEnvironment } from "../src/core/detect";
import { executePlan, type PlanContext, type PlanReport } from "../src/core/plan";
import { FolderRegistry } from "../src/core/registry";
import { gatherSetupFacts, planSetup, type SetupSpec } from "../src/core/plans/setup";
import { ParentGuard } from "../src/git/guard";
import { RepoQueue } from "../src/git/queue";
import { normalizeSettings } from "../src/settings";
import { Sandbox, git, makeRunner, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A vault inside a repository, and a code repository with docs, code, root files and a spec folder. */
async function world() {
  sb = new Sandbox();
  const { root, vault } = sb.parent({});
  const runner = makeRunner();
  const env = await detectEnvironment({ runner, vaultAbs: vault });
  const settings = normalizeSettings({});
  const queue = new RepoQueue();
  const ctx: PlanContext = {
    runner, queue, env, settings,
    guard: new ParentGuard({ runner, queue, repoRoot: env.parent.model!.repoRoot, lockWaitMs: 20 }),
    model: env.parent.model!,
    registry: new FolderRegistry(settings, async () => undefined),
    archiveRoot: sb.path("archives"), archived: new Set(), archives: [],
  };
  const remote = sb.remote();
  const agent = sb.seeded(remote, "agent", { "docs/a.md": "a\n", "docs/sub/b.md": "b\n", "code/x.js": "x\n", "README.md": "r\n", "CHANGELOG.md": "c\n", LICENSE: "l\n", "spec/p.md": "p\n" });
  const run = async (spec: SetupSpec): Promise<PlanReport> => {
    const facts = await gatherSetupFacts(ctx, spec);
    return executePlan(planSetup(spec, facts, ctx), ctx, { confirm: async () => true });
  };
  return { root, vault, remote, agent, run, settings };
}

const base = { mode: "independent", source: "url", path: "Code" } as const;

describe("a partial folder (partial-repository-folders TASK-2)", () => {
  it("writes only the named folders and files, plus the SpecDevShip folders", async () => {
    const w = await world();
    const before = git(w.root, "rev-parse", "HEAD");
    const r = await w.run({ ...base, url: w.remote, sparse: { paths: ["docs", "README.md", "CHANGELOG.md"], partial: false, specdevship: true } });
    expect(r.status).toBe("done");
    const dir = join(w.vault, "Code");
    for (const kept of ["docs/a.md", "docs/sub/b.md", "README.md", "CHANGELOG.md", "spec/p.md"]) expect(existsSync(join(dir, kept)), kept).toBe(true);
    for (const left of ["code", "LICENSE"]) expect(existsSync(join(dir, left)), left).toBe(false);
    expect(git(w.root, "rev-parse", "HEAD")).toBe(before);
    expect(w.settings.folders[0]).toMatchObject({ path: "Code", mode: "independent", exclude: { line: "/Code/" } });
  });

  it("leaves the SpecDevShip folders out when asked, and brings one in when it appears later", async () => {
    const w = await world();
    expect((await w.run({ ...base, url: w.remote, sparse: { paths: ["docs"], partial: false, specdevship: false } })).status).toBe("done");
    const dir = join(w.vault, "Code");
    expect(existsSync(join(dir, "spec"))).toBe(false);

    const w2 = await world();
    await w2.run({ ...base, url: w2.remote, sparse: { paths: ["docs"], partial: false, specdevship: true } });
    const dir2 = join(w2.vault, "Code");
    write(join(w2.agent, "analysis/n.md"), "n\n");
    write(join(w2.agent, "code/y.js"), "y\n");
    git(w2.agent, "add", "-A");
    git(w2.agent, "commit", "-q", "-m", "more");
    git(w2.agent, "push", "-q");
    git(dir2, "pull", "-q", "--no-rebase");
    expect(existsSync(join(dir2, "analysis/n.md"))).toBe(true);
    expect(existsSync(join(dir2, "code"))).toBe(false);
  });

  it("works when asked to skip file contents, even if the server cannot", async () => {
    const w = await world();
    expect((await w.run({ ...base, url: w.remote, sparse: { paths: ["docs"], partial: true, specdevship: false } })).status).toBe("done");
    expect(existsSync(join(w.vault, "Code/docs/a.md"))).toBe(true);
  });

  it("fails clearly when none of the named paths exist", async () => {
    const w = await world();
    const r = await w.run({ ...base, url: w.remote, sparse: { paths: ["nope"], partial: false, specdevship: true } });
    expect(r.status).not.toBe("done");
    expect(JSON.stringify(r)).toContain("nope");
  });

  it("refuses other modes, unsafe names, nothing chosen, and a folder that already has files", async () => {
    const w = await world();
    const sparse = { paths: ["docs"], partial: false, specdevship: false };
    expect((await w.run({ mode: "submodule", source: "url", path: "Code", url: w.remote, sparse })).status).toBe("blocked");
    expect((await w.run({ ...base, url: w.remote, sparse: { ...sparse, paths: ["../x"] } })).status).toBe("blocked");
    expect((await w.run({ ...base, url: w.remote, sparse: { ...sparse, paths: [] } })).status).toBe("blocked");
    write(join(w.vault, "Code/keep.md"), "k\n");
    expect((await w.run({ ...base, url: w.remote, sparse })).status).toBe("blocked");
    expect(existsSync(join(w.vault, "Code/keep.md"))).toBe(true);
  });
});
