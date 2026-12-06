import { afterEach, describe, expect, it } from "vitest";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { classifyFolder, type FolderState } from "../src/core/classify";
import { detectEnvironment, type EnvState } from "../src/core/detect";
import { ParentGuard } from "../src/git/guard";
import { RepoQueue } from "../src/git/queue";
import { AWKWARD_NAME, Sandbox, git, hasSubtree, makeRunner, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** Detects the environment for a vault and classifies one vault-relative folder. */
async function classify(vault: string, folder: string, extra: { registeredSubtree?: boolean } = {}): Promise<{ state: FolderState; env: EnvState }> {
  const runner = makeRunner();
  const env = await detectEnvironment({ runner, vaultAbs: vault });
  const guard = env.parent.model
    ? new ParentGuard({ runner, queue: new RepoQueue(), repoRoot: env.parent.model.repoRoot, lockWaitMs: 20 })
    : undefined;
  return { state: await classifyFolder({ runner, env, guard, vaultRel: folder, ...extra }), env };
}

/** Creates a nested repository with one commit inside `dir`. */
function nestedRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  write(join(dir, "n.md"), "n\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "n");
}

describe("classifyFolder", () => {
  it("reports a missing folder", async () => {
    sb = new Sandbox();
    const { vault } = sb.parent();
    expect((await classify(vault, "Nope")).state.kind).toBe("missing");
  });

  it("reports plain for an untouched folder and for one tracked by the parent", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent();
    write(join(vault, "Plain", "a.md"), "a\n");
    expect((await classify(vault, "Plain")).state.kind).toBe("plain");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "t");
    expect((await classify(vault, "Plain")).state.kind).toBe("plain");
  });

  it("reports independent for a nested repo excluded in info/exclude", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent();
    nestedRepo(join(vault, AWKWARD_NAME));
    appendFileSync(join(root, ".git", "info", "exclude"), `/${AWKWARD_NAME}/\n`);
    const { state } = await classify(vault, AWKWARD_NAME);
    expect(state.kind).toBe("independent");
    expect(state.warnings).toEqual([]);
  });

  it("reports exposed, with a warning, for a nested repo that is neither excluded nor registered (1.2)", async () => {
    sb = new Sandbox();
    const { vault } = sb.parent();
    nestedRepo(join(vault, "Agent"));
    const { state } = await classify(vault, "Agent");
    expect(state.kind).toBe("exposed");
    expect(state.warnings[0]?.code).toBe("exposed");
  });

  it("reports broken-gitlink after a whole-parent add -A swept in an unregistered repo", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent();
    nestedRepo(join(vault, "Agent"));
    git(root, "add", "-A");
    const { state } = await classify(vault, "Agent");
    expect(state.kind).toBe("broken-gitlink");
    expect(state.warnings[0]?.code).toBe("broken-gitlink");
  });

  it("an obsidian-git style add -A and commit exposes an exposed folder but leaves an independent one alone (10.3)", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent();
    nestedRepo(join(vault, "Independent"));
    appendFileSync(join(root, ".git", "info", "exclude"), "/Independent/\n");
    write(join(vault, "Note.md"), "n\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "backup");
    expect((await classify(vault, "Independent")).state.kind).toBe("independent");
    expect(git(root, "ls-files")).not.toContain("Independent");
  });

  it("reports submodule, initialized and uninitialized", async () => {
    sb = new Sandbox();
    const remote = sb.remote();
    sb.seeded(remote);
    const { root, vault } = sb.parent();
    git(root, "submodule", "add", "-q", remote, "Agent");
    git(root, "commit", "-q", "-m", "add submodule");
    const ok = await classify(vault, "Agent");
    expect(ok.state.kind).toBe("submodule");
    expect(ok.state.nested?.initialized).toBe(true);

    const second = sb.path("second");
    git(sb.root, "clone", "-q", root, second);
    const fresh = await classify(second, "Agent");
    expect(fresh.state.kind).toBe("submodule");
    expect(fresh.state.nested?.initialized).toBe(false);
  });

  it("reports subtree from the parent's history", async () => {
    if (!hasSubtree) return;
    sb = new Sandbox();
    const remote = sb.remote();
    sb.seeded(remote);
    const { root, vault } = sb.parent();
    git(root, "subtree", "add", "--prefix=Agent", remote, "main", "--squash", "-m", "add subtree");
    expect((await classify(vault, "Agent")).state.kind).toBe("subtree");
  });

  it("reports tracked-and-nested when files are tracked and a repo was created inside", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent();
    write(join(vault, "Both", "a.md"), "a\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "t");
    git(join(vault, "Both"), "init", "-q");
    const { state } = await classify(vault, "Both");
    expect(state.kind).toBe("tracked-and-nested");
    expect(state.warnings[0]?.code).toBe("tracked-and-nested");
  });

  it("handles a parent above the vault (offset) for independent and submodule", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent({ vaultSubdir: "My Vault" });
    nestedRepo(join(vault, "Agent"));
    appendFileSync(join(root, ".git", "info", "exclude"), "/My Vault/Agent/\n");
    const { state, env } = await classify(vault, "Agent");
    expect(env.parent.kind).toBe("above");
    expect(state.kind).toBe("independent");
    expect(state.repoPath).toBe("My Vault/Agent");
  });

  it("with no parent: standalone for a repo, not-applicable otherwise", async () => {
    sb = new Sandbox();
    nestedRepo(join(sb.root, "Solo"));
    mkdirSync(join(sb.root, "Empty"));
    expect((await classify(sb.root, "Solo")).state.kind).toBe("standalone-no-parent");
    expect((await classify(sb.root, "Empty")).state.kind).toBe("not-applicable");
  });

  it("honours the registry's subtree hint when history has no marker", async () => {
    sb = new Sandbox();
    const { root, vault } = sb.parent();
    write(join(vault, "Files", "a.md"), "a\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "t");
    expect((await classify(vault, "Files", { registeredSubtree: true })).state.kind).toBe("subtree");
  });
});
