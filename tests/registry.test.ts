import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, normalizeSettings, type PluginSettings } from "../src/settings";
import { FolderRegistry, discoverSubmodules, rejectionFor, remoteHasCredentials } from "../src/core/registry";
import { detectEnvironment } from "../src/core/detect";
import { ParentGuard } from "../src/git/guard";
import { RepoQueue } from "../src/git/queue";
import { Sandbox, git, makeRunner, snapshotRepo } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A registry whose "disk" is a JSON string, to prove persistence round-trips. */
function makeRegistry(initial?: unknown) {
  const store = { json: JSON.stringify(initial ?? DEFAULT_SETTINGS) };
  const settings: PluginSettings = normalizeSettings(JSON.parse(store.json));
  const reg = new FolderRegistry(settings, async () => {
    store.json = JSON.stringify(settings);
  });
  return { reg, settings, store, reload: () => normalizeSettings(JSON.parse(store.json)) };
}

describe("settings normalization", () => {
  it("falls back to defaults for missing, wrong-typed or malformed data", () => {
    const s = normalizeSettings({ gitPath: 5, refreshSeconds: -1, pullStrategy: "rebase", folders: [null, { id: "a" }, { id: "x", path: "A", mode: "weird" }] });
    expect(s.gitPath).toBe("");
    expect(s.refreshSeconds).toBe(DEFAULT_SETTINGS.refreshSeconds);
    expect(s.pullStrategy).toBe("merge");
    expect(s.folders).toEqual([{ id: "x", path: "A", mode: "independent" }]);
    expect(normalizeSettings(undefined).folders).toEqual([]);
  });

  it("drops duplicate ids and keeps subtree and exclude records", () => {
    const s = normalizeSettings({
      folders: [
        { id: "1", path: "A", mode: "subtree", subtree: { remote: "r", branch: "main", squash: false } },
        { id: "1", path: "B", mode: "subtree" },
        { id: "2", path: "C", mode: "independent", exclude: { file: "gitignore", line: "/C/" } },
      ],
    });
    expect(s.folders.map((f) => f.id)).toEqual(["1", "2"]);
    expect(s.folders[0]?.subtree).toEqual({ remote: "r", branch: "main", squash: false });
    expect(s.folders[1]?.exclude).toEqual({ file: "gitignore", line: "/C/" });
  });
});

describe("registry (2.1, 2.2, 2.4)", () => {
  it("registers two folders independently and persists them across a reload (2.1, 2.2)", async () => {
    const { reg, reload } = makeRegistry();
    const a = await reg.add("Agents/Alpha", "independent");
    const b = await reg.add("Agents/Beta", "submodule");
    expect(a.id).not.toBe(b.id);
    const again = reload();
    expect(again.folders.map((f) => [f.path, f.mode])).toEqual([["Agents/Alpha", "independent"], ["Agents/Beta", "submodule"]]);
  });

  it.each([
    ["", /vault root/],
    [".obsidian", /settings folder/],
    [".obsidian/plugins/x", /settings folder/],
    ["Notes/.git", /\.git/],
    ["../outside", /outside/],
  ])("rejects %j", (path, message) => {
    expect(rejectionFor(path, [])).toMatch(message);
  });

  it("rejects a folder nested in, containing, or equal to a managed folder (2.4)", async () => {
    const { reg } = makeRegistry();
    await reg.add("Agents/Alpha", "independent");
    await expect(reg.add("Agents/Alpha/Sub", "independent")).rejects.toThrow(/inside the managed folder/);
    await expect(reg.add("Agents", "independent")).rejects.toThrow(/contains the managed folder/);
    await expect(reg.add("Agents/Alpha", "independent")).rejects.toThrow(/already managed/);
    await expect(reg.add("Agents/Alpha2", "independent")).resolves.toBeTruthy();
  });

  it("honours a custom config folder name", () => {
    expect(rejectionFor("cfg/plugins", [], "cfg")).toMatch(/settings folder/);
    expect(rejectionFor(".obsidian", [], "cfg")).toBeNull();
  });

  it("follows a rename and finds the container of a path", async () => {
    const { reg } = makeRegistry();
    const f = await reg.add("Agents/Alpha", "independent");
    expect(await reg.handleRename("Agents/Alpha", "Agents/Gamma")).toBe(true);
    expect(reg.get(f.id)?.path).toBe("Agents/Gamma");
    expect(reg.containing("Agents/Gamma/deep/n.md")?.id).toBe(f.id);
    expect(await reg.handleRename("Nope", "X")).toBe(false);
  });

  it("refuses subtree remotes that contain a password or token", async () => {
    const { reg } = makeRegistry();
    await expect(reg.add("S", "subtree", { subtree: { remote: "https://user:tok@example.com/r.git", branch: "main", squash: true } })).rejects.toThrow(/password or token/);
    expect(remoteHasCredentials("git@example.com:o/r.git")).toBe(false);
    expect(remoteHasCredentials("ssh://git@example.com/o/r.git")).toBe(false);
    expect(remoteHasCredentials("https://example.com/o/r.git")).toBe(false);
    expect(remoteHasCredentials("https://user:tok@example.com/o/r.git")).toBe(true);
  });

  it("removing an entry changes no Git state (2.3)", async () => {
    sb = new Sandbox();
    const { root } = sb.parent();
    const { reg } = makeRegistry();
    const f = await reg.add("Agent", "independent");
    const before = snapshotRepo(root);
    await reg.remove(f.id);
    expect(reg.list()).toHaveLength(0);
    expect(snapshotRepo(root)).toEqual(before);
    await reg.remove("missing");
  });
});

describe("submodule discovery (REQ-2.0.3)", () => {
  it("offers registered submodules inside the vault, skipping managed and outside ones", async () => {
    sb = new Sandbox();
    const remote = sb.remote();
    sb.seeded(remote);
    const { root, vault } = sb.parent({ vaultSubdir: "Vault" });
    git(root, "submodule", "add", "-q", remote, "Vault/Agent");
    git(root, "submodule", "add", "-q", remote, "Outside");
    git(root, "commit", "-q", "-m", "subs");
    const runner = makeRunner();
    const env = await detectEnvironment({ runner, vaultAbs: vault });
    const guard = new ParentGuard({ runner, queue: new RepoQueue(), repoRoot: root });
    expect(await discoverSubmodules(guard, env.parent.model!, [])).toEqual(["Agent"]);
    expect(await discoverSubmodules(guard, env.parent.model!, [{ id: "1", path: "Agent", mode: "submodule" }])).toEqual([]);
  });

  it("returns nothing when there is no .gitmodules", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent();
    const runner = makeRunner();
    const env = await detectEnvironment({ runner, vaultAbs: vault });
    const guard = new ParentGuard({ runner, queue: new RepoQueue(), repoRoot: root });
    expect(await discoverSubmodules(guard, env.parent.model!, [])).toEqual([]);
  });
});
