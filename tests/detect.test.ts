import { afterEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { detectEnvironment, findParent, hasSubtree } from "../src/core/detect";
import { absFromVault, isInside, joinPosix, normalizeVaultPath, repoRel, vaultRelFromAbs } from "../src/core/paths";
import { GitRunner } from "../src/git/runner";
import { CommandLog } from "../src/git/log";
import { Sandbox, hasSubtree as realHasSubtree, isolatedEnv, makeRunner } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

describe("environment detection", () => {
  it("reports no parent repository for a plain folder (1.1)", async () => {
    sb = new Sandbox();
    const env = await detectEnvironment({ runner: makeRunner(), vaultAbs: sb.root });
    expect(env.git.ok).toBe(true);
    expect(env.git.version).toMatch(/^\d+\.\d+/);
    expect(env.parent.kind).toBe("none");
  });

  it("finds a parent at the vault root", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent();
    const p = await findParent(makeRunner(), vault);
    expect(p.kind).toBe("root");
    expect(p.model?.offset).toBe("");
    expect(p.model?.repoRoot).toBe(root);
  });

  it("finds a parent above the vault and reports the offset", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent({ vaultSubdir: "My Vault" });
    const p = await findParent(makeRunner(), vault);
    expect(p.kind).toBe("above");
    expect(p.model?.offset).toBe("My Vault");
    expect(p.model?.repoRoot).toBe(root);
  });

  it("reports git missing as an issue and disables everything (1.3)", async () => {
    sb = new Sandbox();
    const runner = new GitRunner({ gitPath: "git-does-not-exist", log: new CommandLog(), baseEnv: isolatedEnv });
    const env = await detectEnvironment({ runner, vaultAbs: sb.root, configuredGitPath: "also-missing", fallbacks: [], searchPath: false });
    expect(env.git.ok).toBe(false);
    expect(env.subtree).toBe(false);
    expect(env.issues.map((i) => i.code)).toEqual(["git-missing"]);
    expect(env.issues[0]?.action).toBe("open-settings");
  });

  it("falls back to a later candidate when the configured path is wrong", async () => {
    sb = new Sandbox();
    const env = await detectEnvironment({ runner: makeRunner(), vaultAbs: sb.root, configuredGitPath: "nope-git", fallbacks: [] });
    expect(env.git.ok).toBe(true);
    expect(env.git.path).toBe("git");
  });

  it("detects subtree as present on this machine", async () => {
    expect(await hasSubtree(makeRunner())).toBe(realHasSubtree);
  });

  it("reports subtree missing as an issue that leaves other modes enabled (1.4)", async () => {
    sb = new Sandbox();
    // Stand-in runner that behaves like a Git without the contrib subtree command.
    const real = makeRunner();
    const fake = Object.create(real) as GitRunner;
    fake.run = async (o) =>
      o.args[0] === "subtree"
        ? { stdout: "", stderr: "git: 'subtree' is not a git command. See 'git --help'.", code: 1 }
        : real.run(o);
    const env = await detectEnvironment({ runner: fake, vaultAbs: sb.root });
    expect(env.git.ok).toBe(true);
    expect(env.subtree).toBe(false);
    expect(env.issues.map((i) => i.code)).toEqual(["subtree-missing"]);
  });
});

describe("path model", () => {
  const model = { vaultAbs: join("/v", "Vault"), repoRoot: "/v", offset: "Vault" };

  it("maps vault-relative to repo-relative and back", () => {
    expect(repoRel(model, "Agents/Notes")).toBe("Vault/Agents/Notes");
    expect(repoRel({ ...model, offset: "" }, "Agents")).toBe("Agents");
    expect(vaultRelFromAbs(model, absFromVault(model, "Agents/Notes"))).toBe("Agents/Notes");
    expect(vaultRelFromAbs(model, "/elsewhere")).toBeNull();
  });

  it("normalizes user paths and rejects escapes", () => {
    expect(normalizeVaultPath("\\Agents\\.\\Notes\\")).toBeNull();
    expect(normalizeVaultPath("Agents\\Notes/")).toBe("Agents/Notes");
    expect(normalizeVaultPath("../x")).toBeNull();
    expect(normalizeVaultPath("C:/x")).toBeNull();
    expect(normalizeVaultPath("")).toBe("");
  });

  it("answers containment on whole path segments", () => {
    expect(isInside("a/b", "a/b/c")).toBe(true);
    expect(isInside("a/b", "a/bc")).toBe(false);
    expect(isInside("", "anything")).toBe(true);
    expect(joinPosix("a\\b", "", "/c/")).toBe("a/b/c");
  });
});
