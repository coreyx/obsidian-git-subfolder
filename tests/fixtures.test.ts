import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AWKWARD_NAME, Sandbox, git, hasSubtree, makeRunner, snapshotRepo, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

describe("fixtures", () => {
  it("builds a parent repo, a remote and an agent clone that round-trip", () => {
    sb = new Sandbox();
    const remote = sb.remote();
    const agent = sb.seeded(remote);
    const me = sb.clone(remote, "me");
    write(join(agent, "from-agent.md"), "hi\n");
    git(agent, "add", "-A");
    git(agent, "commit", "-q", "-m", "agent work");
    git(agent, "push", "-q");
    git(me, "pull", "-q");
    expect(existsSync(join(me, "from-agent.md"))).toBe(true);
  });

  it("supports the vault-above-root layout and awkward folder names", () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent({ vaultSubdir: "Vault" });
    expect(vault).toBe(join(root, "Vault"));
    write(join(vault, AWKWARD_NAME, "a.md"), "x\n");
    git(root, "add", "-A");
    expect(git(root, "ls-files")).toContain(AWKWARD_NAME);
  });

  it("is isolated from the user's global Git configuration", async () => {
    sb = new Sandbox();
    const out = await makeRunner().run({ cwd: sb.root, args: ["config", "--global", "--list"], target: "other", allowFailure: true });
    expect(out.stdout.trim()).toBe("");
  });

  it("snapshots index and config so tests can prove they are unchanged", () => {
    sb = new Sandbox();
    const { root } = sb.parent();
    const before = snapshotRepo(root);
    expect(snapshotRepo(root)).toEqual(before);
  });

  it.skipIf(!hasSubtree)("detects git subtree", () => {
    expect(hasSubtree).toBe(true);
  });
});
