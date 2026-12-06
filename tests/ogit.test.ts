import { describe, expect, it } from "vitest";
import { ogitNotices, probeObsidianGit, type OgitHost } from "../src/core/ogit";

/** A fake host with obsidian-git on or off and a given data.json. */
function host(enabled: boolean, data: string | null | (() => never)): OgitHost & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    isPluginEnabled: (id) => enabled && id === "obsidian-git",
    readConfigFile: async (p) => {
      reads.push(p);
      if (typeof data === "function") data();
      return data as string | null;
    },
  };
}

describe("probeObsidianGit", () => {
  it("returns not enabled and reads nothing when the plugin is absent (10.1)", async () => {
    const h = host(false, "{}");
    expect(await probeObsidianGit(h)).toEqual({ enabled: false });
    expect(h.reads).toEqual([]);
  });

  it("reads only the three settings it cares about", async () => {
    const h = host(true, JSON.stringify({ updateSubmodules: true, basePath: "x", gitDir: "", other: 1, token: "secret" }));
    const p = await probeObsidianGit(h);
    expect(p.enabled).toBe(true);
    expect(p.settings).toEqual({ updateSubmodules: true, basePath: "x", gitDir: "" });
    expect(h.reads).toEqual(["plugins/obsidian-git/data.json"]);
  });

  it.each([["not json"], [null], ["[1,2]"], ["null"]])("treats %j as unknown settings, not an error", async (data) => {
    const p = await probeObsidianGit(host(true, data));
    expect(p).toEqual({ enabled: true });
  });

  it("survives a throwing host", async () => {
    const p = await probeObsidianGit(host(true, () => { throw new Error("denied"); }));
    expect(p).toEqual({ enabled: true });
  });
});

describe("ogitNotices", () => {
  const ctx = { vaultAbs: "/v", repoRoot: "/v" };

  it("gives no notices when obsidian-git is absent (10.5, 10.1)", () => {
    expect(ogitNotices({ enabled: false }, { ...ctx, kinds: ["submodule", "subtree"] })).toEqual([]);
  });

  it("explains submodule and subtree behaviour matching the folder mode (10.2)", () => {
    const sub = ogitNotices({ enabled: true }, { ...ctx, kinds: ["submodule"] }).map((n) => n.code);
    expect(sub).toEqual(["submodule-pointer", "submodule-pull"]);
    const tree = ogitNotices({ enabled: true }, { ...ctx, kinds: ["subtree"] }).map((n) => n.code);
    expect(tree).toEqual(["subtree-files"]);
    expect(ogitNotices({ enabled: true }, { ...ctx, kinds: ["independent"] })).toEqual([]);
  });

  it("warns about 'update submodules' only when it is on and a submodule is managed (10.5)", () => {
    const on = { enabled: true, settings: { updateSubmodules: true } };
    expect(ogitNotices(on, { ...ctx, kinds: ["submodule"] }).map((n) => n.code)).toContain("update-submodules");
    expect(ogitNotices(on, { ...ctx, kinds: ["independent"] }).map((n) => n.code)).not.toContain("update-submodules");
    const off = { enabled: true, settings: { updateSubmodules: false } };
    expect(ogitNotices(off, { ...ctx, kinds: ["submodule"] }).map((n) => n.code)).not.toContain("update-submodules");
  });

  it("flags a custom git dir or a base path pointing at a different repository", () => {
    expect(ogitNotices({ enabled: true, settings: { gitDir: "/elsewhere/.git" } }, { ...ctx, kinds: [] }).map((n) => n.code)).toEqual(["different-repo"]);
    expect(ogitNotices({ enabled: true, settings: { basePath: "sub" } }, { ...ctx, kinds: [] }).map((n) => n.code)).toEqual(["different-repo"]);
    expect(ogitNotices({ enabled: true, settings: { basePath: "." } }, { ...ctx, kinds: [] })).toEqual([]);
    expect(ogitNotices({ enabled: true, settings: { basePath: "" } }, { ...ctx, kinds: [] })).toEqual([]);
  });
});
