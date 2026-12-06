import { afterEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { Core } from "../src/app";
import { gatherSetupFacts, planSetup } from "../src/core/plans/setup";
import { buildDiagnostics } from "../src/core/diagnostics";
import type { FolderSnapshot } from "../src/core/store";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/settings";
import { Sandbox, git, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A Core over a real vault, with the isolated Git environment used by every other test. */
async function core(overrides: Record<string, unknown> = {}) {
  sb = new Sandbox();
  const { root, vault } = sb.parent();
  const settings = normalizeSettings({ ...DEFAULT_SETTINGS, ...overrides });
  const incoming: string[] = [];
  const c = new Core(
    { vaultAbs: vault, configDir: ".obsidian", settings, save: async () => undefined, ogit: { isPluginEnabled: () => false, readConfigFile: async () => null }, pluginVersion: "0.0.0-test", onIncoming: (s) => incoming.push(s.id) },
    {},
  );
  await c.init();
  return { c, root, vault, settings, incoming };
}

describe("Core", () => {
  it("detects the environment and runs a setup plan end to end, then reflects it in the store", async () => {
    const { c, vault, root } = await core();
    expect(c.env.git.ok).toBe(true);
    expect(c.env.parent.kind).toBe("root");
    write(join(vault, "Agent", "n.md"), "n\n");
    const ctx = c.planContext();
    const spec = { mode: "independent" as const, source: "new" as const, path: "Agent" };
    const plan = planSetup(spec, await gatherSetupFacts(ctx, spec), ctx);
    const report = await c.runPlan(plan, ctx, { confirm: async () => true });
    expect(report.status).toBe("done");
    expect(c.store.all().map((s) => [s.folder.path, s.state.kind])).toEqual([["Agent", "independent"]]);
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(c.busy).toBe(false);
  });

  it("puts archives outside the vault by default and honours the backup setting", async () => {
    const { c, vault, settings } = await core();
    expect(c.archiveRoot().startsWith(vault)).toBe(false);
    settings.backupDir = sb!.path("my-backups");
    expect(c.archiveRoot()).toBe(sb!.path("my-backups"));
  });
});

describe("existing submodules", () => {
  it("are discovered at startup and can all be added in one step", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent();
    const remote = sb.remote();
    sb.seeded(remote, "agent", { "a.md": "base" });
    git(root, "submodule", "add", "-q", remote, "Agent");
    git(root, "commit", "-q", "-m", "existing submodule");
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS });
    const c = new Core({ vaultAbs: vault, configDir: ".obsidian", settings, save: async () => undefined, ogit: { isPluginEnabled: () => false, readConfigFile: async () => null }, pluginVersion: "0", onIncoming: () => undefined });
    await c.init();
    expect(c.discovered).toEqual(["Agent"]);
    expect(await c.adoptDiscovered()).toBe(1);
    expect(c.discovered).toEqual([]);
    expect(c.store.all().map((s) => [s.folder.path, s.state.kind])).toEqual([["Agent", "submodule"]]);
  });
});

describe("adding a server from the view (TASK-12)", () => {
  it("lists the host, saves, and gives the folder links", async () => {
    const { c, settings } = await core();
    let saved = 0;
    (c.host as { save: () => Promise<void> }).save = async () => { saved++; };
    expect(await c.addHost("Git.Example.com", "forgejo")).toBeUndefined();
    expect(settings.customHosts).toEqual([{ host: "git.example.com", kind: "forgejo" }]);
    expect(saved).toBe(1);
  });

  it("refuses a built-in host, a duplicate and a bad name, with a reason, and saves nothing", async () => {
    const { c, settings } = await core();
    let saved = 0;
    (c.host as { save: () => Promise<void> }).save = async () => { saved++; };
    expect(await c.addHost("github.com", "github")).toMatch(/built in/);
    expect(await c.addHost("not a host", "github")).toMatch(/server's name/);
    await c.addHost("git.example.com", "forgejo");
    expect(await c.addHost("git.example.com", "gitlab")).toMatch(/already in the list/);
    expect(settings.customHosts).toHaveLength(1);
    expect(saved).toBe(1);
  });
});

describe("diagnostics (11.4)", () => {
  it("lists versions, modes and vault-relative paths, with no absolute path and no credentials", async () => {
    const { c, vault, settings } = await core();
    await c.registry.add("Agent", "subtree", { subtree: { remote: "https://example.com/org/repo.git", branch: "main", squash: true } });
    // A stored remote with credentials must never be echoed back, even if one slipped in by hand.
    settings.folders[0]!.subtree!.remote = "https://user:secret-token@example.com/org/repo.git";
    await c.store.refresh();
    const text = buildDiagnostics({ pluginVersion: "1.2.3", env: c.env, ogit: c.ogit, settings, snapshots: c.store.all(), homePath: "/home/someone" });
    expect(text).toContain("Git Subfolder 1.2.3");
    expect(text).toContain("- Agent: subtree");
    expect(text).toContain("https://example.com/org/repo.git");
    expect(text).not.toContain("secret-token");
    expect(text).not.toContain("user:");
    expect(text.replace(/\\/g, "/")).not.toContain(vault.replace(/\\/g, "/"));
    expect(text).not.toContain(sb!.path(""));
  });
  it("says whether pull requests are on and whether a token is set, without server names or secret values (TASK-11)", async () => {
    const { c, settings } = await core();
    settings.showPullRequests = true;
    settings.customHosts.push({ host: "private-forge.example.net", kind: "forgejo", tokenSecretId: "my-forge-token" }, { host: "ghe.example.net", kind: "github" });
    const withToken = buildDiagnostics({ pluginVersion: "1", env: c.env, ogit: c.ogit, settings, snapshots: [], secretIsSet: (id) => id === "my-forge-token" });
    expect(withToken).toContain("Pull requests: on");
    expect(withToken).toContain("Server 1: forgejo, token set");
    expect(withToken).toContain("Server 2: github");
    const without = buildDiagnostics({ pluginVersion: "1", env: c.env, ogit: c.ogit, settings, snapshots: [], secretIsSet: () => false });
    expect(without).toContain("Server 1: forgejo, token not set");
    for (const text of [withToken, without]) {
      expect(text).not.toContain("private-forge");
      expect(text).not.toContain("ghe.example");
      expect(text).not.toContain("my-forge-token");
    }
  });

  it("reports the link check as numbers only, with no note names (link-repair TASK-5)", async () => {
    const { c, settings } = await core();
    const text = buildDiagnostics({ pluginVersion: "1", env: c.env, ogit: c.ogit, settings, snapshots: [], linkCounts: { broken: 2, retargeted: 1, removed: 0, canvases: 3 } });
    expect(text).toContain("Link check after a pull: on; last result: 2 broken, 1 redirected, 0 removed, 3 canvases");
    expect(buildDiagnostics({ pluginVersion: "1", env: c.env, ogit: c.ogit, settings, snapshots: [] })).toContain("Link check after a pull: on");
  });

  it("marks a partial folder in diagnostics without naming what it includes (partial-repository-folders TASK-7)", async () => {
    const { c, settings } = await core();
    settings.folders.push({ id: "f1", path: "Code", mode: "independent" });
    const snap = { id: "f1", folder: settings.folders[0]!, state: { kind: "independent", reasons: [], warnings: [] }, behind: 0, ahead: 0, sparse: ["secret-name"] } as unknown as FolderSnapshot;
    const text = buildDiagnostics({ pluginVersion: "1", env: c.env, ogit: c.ogit, settings, snapshots: [snap] });
    expect(text).toContain("partial checkout");
    expect(text).not.toContain("secret-name");
  });
});
