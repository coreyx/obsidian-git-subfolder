import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Core } from "../src/app";
import { archiveCheck, recordOf } from "../src/core/archiveProject";
import { gatherSetupFacts, planSetup, type SetupSpec } from "../src/core/plans/setup";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/settings";
import { Sandbox, git, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A Core over a real vault with one independent folder cloned from a remote. */
async function vaultWithFolder(spec: Partial<SetupSpec> = {}) {
  sb = new Sandbox();
  const { root, vault } = sb.parent();
  const remote = sb.remote("proj.git");
  const agent = sb.seeded(remote, "proj-agent", { "README.md": "seed\n", "docs/a.md": "a\n" });
  const settings = normalizeSettings({ ...DEFAULT_SETTINGS, backupDir: sb.path("backups") });
  const c = new Core({ vaultAbs: vault, configDir: ".obsidian", settings, save: async () => undefined, ogit: { isPluginEnabled: () => false, readConfigFile: async () => null }, pluginVersion: "0", onIncoming: () => undefined });
  await c.init();
  const ctx = c.planContext();
  const full: SetupSpec = { mode: "independent", source: "url", path: "Proj", url: remote, ...spec };
  const report = await c.runPlan(planSetup(full, await gatherSetupFacts(ctx, full), ctx), ctx, { confirm: async () => true });
  expect(report.status).toBe("done");
  const snap = () => c.store.all()[0]!;
  return { c, root, vault, remote, agent, settings, snap, dir: join(vault, "Proj") };
}

describe("archiveCheck (TASK-7)", () => {
  it("allows removal for a clean, pushed independent folder with a reachable remote", async () => {
    const v = await vaultWithFolder();
    const check = await archiveCheck(v.c, v.snap());
    expect(check).toEqual({ canKeep: true, canRemove: true, problems: [] });
  });

  it("names each thing that would be lost: changes, unpushed commits, stashes and an unreachable remote", async () => {
    const v = await vaultWithFolder();
    write(join(v.dir, "new.md"), "x\n");
    await v.c.store.refresh();
    let check = await archiveCheck(v.c, v.snap());
    expect(check.canRemove).toBe(false);
    expect(check.problems[0]).toMatch(/1 change that is not committed/);

    git(v.dir, "add", "-A");
    git(v.dir, "commit", "-q", "-m", "local only");
    await v.c.store.refresh();
    check = await archiveCheck(v.c, v.snap());
    expect(check.problems.join(" ")).toMatch(/1 commit is not on the remote/);

    git(v.dir, "push", "-q");
    write(join(v.dir, "README.md"), "edited\n");
    git(v.dir, "stash", "-q");
    await v.c.store.refresh();
    check = await archiveCheck(v.c, v.snap());
    expect(check.problems.join(" ")).toMatch(/1 stashed change/);

    git(v.dir, "stash", "drop", "-q");
    git(v.dir, "remote", "set-url", "origin", sb!.path("gone.git"));
    await v.c.store.refresh();
    check = await archiveCheck(v.c, v.snap());
    expect(check.problems.join(" ")).toMatch(/did not answer/);
  });

  it("refuses removal for a folder that is not independent, but always allows keeping the files", async () => {
    const v = await vaultWithFolder();
    const s = v.snap();
    const sub = { ...s, state: { ...s.state, kind: "submodule" as const }, folder: { ...s.folder, mode: "submodule" as const } };
    const check = await archiveCheck(v.c, sub);
    expect(check.canKeep).toBe(true);
    expect(check.canRemove).toBe(false);
    expect(check.problems[0]).toMatch(/Only independent folders/);
  });

  it("refuses removal when the folder has no remote", async () => {
    const v = await vaultWithFolder();
    git(v.dir, "remote", "remove", "origin");
    await v.c.store.refresh();
    expect((await archiveCheck(v.c, v.snap())).problems.join(" ")).toMatch(/no remote/);
  });
});

describe("recordOf (TASK-7)", () => {
  it("keeps the remote address, branch, last commit and included paths, with no local path or credential", async () => {
    const v = await vaultWithFolder({ sparse: { paths: ["docs", "README.md"], partial: false, specdevship: true } });
    const rec = recordOf(v.snap(), true, new Date("2026-01-02T03:04:05Z"));
    expect(rec).toMatchObject({ removed: true, archivedAt: "2026-01-02T03:04:05.000Z", folder: { path: "Proj", mode: "independent" } });
    expect(rec.branch).toBeTruthy();
    expect(rec.last?.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(rec.sparse?.paths.sort()).toEqual(["README.md", "docs"]);
    expect(rec.sparse?.specdevship).toBe(true);
    const text = JSON.stringify(rec);
    expect(text).not.toContain(v.vault);
    expect(text).not.toMatch(/:\/\/[^/@]*@/);
  });

  it("survives a save and load, and drops entries that are malformed or also active", () => {
    const folder = { id: "x", path: "P", mode: "independent" };
    const settings = normalizeSettings({ folders: [{ id: "live", path: "L", mode: "independent" }], archived: [
      { folder, removed: true, archivedAt: "2026-01-01T00:00:00Z", remoteUrl: "https://example.com/o/r", last: { sha: "a".repeat(40), subject: "s", time: 1 } },
      { folder: { id: "live", path: "L", mode: "independent" }, removed: false, archivedAt: "2026-01-01T00:00:00Z" },
      { folder: { id: "bad" }, archivedAt: "2026-01-01T00:00:00Z" },
      "junk",
    ] });
    expect(settings.archived.map((a) => a.folder.id)).toEqual(["x"]);
    expect(normalizeSettings(JSON.parse(JSON.stringify(settings))).archived).toEqual(settings.archived);
    expect(normalizeSettings({}).archived).toEqual([]);
  });
});

describe("archiveProject and restoreProject (TASK-8)", () => {
  it("keeping the files stops managing the folder and leaves everything in place", async () => {
    const v = await vaultWithFolder();
    const { archiveProject } = await import("../src/core/archiveProject");
    const rec = await archiveProject(v.c, v.snap(), false);
    expect(rec.removed).toBe(false);
    expect(v.c.registry.list()).toHaveLength(0);
    expect(v.settings.archived).toHaveLength(1);
    expect(existsSync(join(v.dir, "README.md"))).toBe(true);
    expect(existsSync(join(v.dir, "Proj.md"))).toBe(false);
  });

  it("removing copies to the backup folder first, deletes the files, leaves a note, and can be restored", async () => {
    const v = await vaultWithFolder({ sparse: { paths: ["docs"], partial: false, specdevship: false } });
    const { archiveProject, restoreProject } = await import("../src/core/archiveProject");
    const id = v.snap().id;
    const rec = await archiveProject(v.c, v.snap(), true);
    expect(rec.removed).toBe(true);
    expect(readdirSync(v.dir)).toEqual(["Proj.md"]);
    expect(readFileSync(join(v.dir, "Proj.md"), "utf8")).toContain("Restore archived project");
    expect(readdirSync(v.settings.backupDir)).toHaveLength(1);
    expect(v.c.store.all()).toHaveLength(0);
    expect(git(v.root, "status", "--porcelain")).toBe("");

    // The user's own words in the note survive the restore.
    writeFileSync(join(v.dir, "Proj.md"), "My reason: parked.\n\n" + readFileSync(join(v.dir, "Proj.md"), "utf8"));
    await restoreProject(v.c, v.settings.archived[0]!);
    expect(v.settings.archived).toHaveLength(0);
    expect(v.c.store.all().map((s) => [s.folder.path, s.state.kind, s.sparse])).toEqual([["Proj", "independent", ["docs"]]]);
    expect(existsSync(join(v.dir, "docs", "a.md"))).toBe(true);
    expect(existsSync(join(v.dir, "README.md"))).toBe(false);
    expect(readFileSync(join(v.dir, "Proj.md"), "utf8")).toContain("My reason: parked.");
    expect(id).not.toBe("");
    expect(git(v.root, "status", "--porcelain")).toBe("");
  });

  it("refuses to remove when something would be lost, and changes nothing", async () => {
    const v = await vaultWithFolder();
    const { archiveProject } = await import("../src/core/archiveProject");
    write(join(v.dir, "wip.md"), "x\n");
    await v.c.store.refresh();
    await expect(archiveProject(v.c, v.snap(), true)).rejects.toThrow(/not committed/);
    expect(v.c.registry.list()).toHaveLength(1);
    expect(v.settings.archived).toHaveLength(0);
    expect(existsSync(join(v.dir, "wip.md"))).toBe(true);
  });

  it("restoring a kept folder lists it again, and restoring over other files is refused", async () => {
    const v = await vaultWithFolder();
    const { archiveProject, restoreProject } = await import("../src/core/archiveProject");
    await archiveProject(v.c, v.snap(), false);
    await restoreProject(v.c, v.settings.archived[0]!);
    expect(v.c.registry.list().map((f) => f.path)).toEqual(["Proj"]);

    await archiveProject(v.c, v.snap(), true);
    write(join(v.dir, "other.md"), "in the way\n");
    await expect(restoreProject(v.c, v.settings.archived[0]!)).rejects.toThrow(/other files/);
    expect(v.settings.archived).toHaveLength(1);
  });
});

describe("keeping notes and diagnostics current (TASK-11)", () => {
  it("rewrites a stale generated section, keeps the user's text, and does nothing when it is current", async () => {
    const { refreshArchiveNotes } = await import("../src/core/archiveProject");
    const { applyArchiveNote, renderArchiveNote } = await import("../src/core/archiveNote");
    const v = await vaultWithFolder();
    const rec = { folder: { id: "old", path: "Gone/Thing", mode: "independent" as const }, removed: true, archivedAt: "2026-01-01T00:00:00.000Z", remoteUrl: "https://git.example.org/me/thing.git", branch: "main" };
    v.settings.archived.push(rec);
    const file = join(v.vault, "Gone", "Thing", "Thing.md");
    // Written while the server was unknown, so there are no links yet.
    write(file, "My own words.\n\n" + applyArchiveNote(undefined, renderArchiveNote(rec, { customHosts: [] }), "Thing"));
    expect(readFileSync(file, "utf8")).not.toContain("](https://git.example.org");
    v.settings.customHosts.push({ host: "git.example.org", kind: "forgejo" });
    expect(await refreshArchiveNotes(v.c)).toBe(1);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("](https://git.example.org/me/thing)");
    expect(text).toContain("My own words.");
    expect(await refreshArchiveNotes(v.c)).toBe(0);
  });

  it("does not recreate a note the user deleted, and ignores projects whose files were kept", async () => {
    const { refreshArchiveNotes } = await import("../src/core/archiveProject");
    const v = await vaultWithFolder();
    v.settings.archived.push({ folder: { id: "a", path: "Nope", mode: "independent" }, removed: true, archivedAt: "2026-01-01T00:00:00.000Z" });
    v.settings.archived.push({ folder: { id: "b", path: "Kept", mode: "independent" }, removed: false, archivedAt: "2026-01-01T00:00:00.000Z" });
    expect(await refreshArchiveNotes(v.c)).toBe(0);
    expect(existsSync(join(v.vault, "Nope"))).toBe(false);
  });

  it("counts archived projects in the diagnostics without naming them", async () => {
    const v = await vaultWithFolder();
    v.settings.archived.push({ folder: { id: "a", path: "Secret Client/Project", mode: "independent" }, removed: true, archivedAt: "2026-01-01T00:00:00.000Z" });
    v.settings.archived.push({ folder: { id: "b", path: "Other", mode: "independent" }, removed: false, archivedAt: "2026-01-01T00:00:00.000Z" });
    const text = v.c.diagnostics();
    expect(text).toContain("Archived projects: 2 (1 with files removed)");
    expect(text).toContain("Parallel Git commands: 6");
    expect(text).not.toContain("Secret Client");
  });
});
