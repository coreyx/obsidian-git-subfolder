import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { NestedRepo } from "../src/core/repo";
import { RepoQueue } from "../src/git/queue";
import { Sandbox, git, makeRunner, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/** A remote with docs and code, an agent clone to push from, and a partial clone including only docs and README.md. */
function world() {
  sb = new Sandbox();
  const remote = sb.remote();
  const agent = sb.seeded(remote, "agent", { "docs/a.md": "a\n", "docs/old.md": "o\n", "code/x.js": "x\n", "README.md": "r\n", LICENSE: "l\n" });
  const dir = sb.path("partial");
  git(sb.path("."), "clone", "-q", "--no-checkout", remote, dir);
  git(dir, "sparse-checkout", "set", "--no-cone", "/docs", "/README.md");
  git(dir, "checkout", "-q", "main");
  const repo = new NestedRepo({ runner: makeRunner(), queue: new RepoQueue() }, dir);
  const push = (files: Record<string, string>, remove: string[] = [], rename: [string, string][] = []): void => {
    for (const [f, c] of Object.entries(files)) write(join(agent, f), c);
    for (const r of remove) git(agent, "rm", "-q", r);
    for (const [a, b] of rename) { write(join(agent, "docs/.keep"), ""); git(agent, "mv", a, b); }
    git(agent, "add", "-A");
    git(agent, "commit", "-q", "-m", "change");
    git(agent, "push", "-q");
    git(dir, "fetch", "-q");
  };
  return { dir, repo, push };
}

describe("a partial checkout (partial-repository-folders TASK-3)", () => {
  it("knows which paths it includes, and a whole clone has none", async () => {
    const w = world();
    expect(await w.repo.sparsePaths()).toEqual(["docs", "README.md"]);
    const whole = sb!.clone(sb!.path("remote.git"), "whole");
    expect(await new NestedRepo({ runner: makeRunner(), queue: new RepoQueue() }, whole).sparsePaths()).toBeUndefined();
  });

  it("lists nothing outside the checkout as a change", async () => {
    const w = world();
    expect((await w.repo.status()).unstaged).toEqual([]);
    write(join(w.dir, "docs/a.md"), "changed\n");
    expect((await w.repo.status()).unstaged.map((c) => c.path)).toEqual(["docs/a.md"]);
  });

  it("does not list an upstream commit that touches only other paths", async () => {
    const w = world();
    w.push({ "code/y.js": "y\n" });
    const scope = await w.repo.sparsePaths();
    expect((await w.repo.incoming()).commits).toHaveLength(1);
    expect((await w.repo.incoming(undefined, scope)).commits).toHaveLength(0);
  });

  it("lists only the included files of a commit that touches both", async () => {
    const w = world();
    w.push({ "docs/new.md": "n\n", "code/z.js": "z\n" });
    const inc = await w.repo.incoming(undefined, await w.repo.sparsePaths());
    expect(inc.commits).toHaveLength(1);
    expect(inc.files.map((f) => f.path)).toEqual(["docs/new.md"]);
  });

  it("writes new included files on a pull and nothing else", async () => {
    const w = world();
    w.push({ "docs/new.md": "n\n", "code/z.js": "z\n", "LICENSE": "l2\n" });
    git(w.dir, "pull", "-q", "--no-rebase");
    expect(existsSync(join(w.dir, "docs/new.md"))).toBe(true);
    expect(existsSync(join(w.dir, "code"))).toBe(false);
    expect(existsSync(join(w.dir, "LICENSE"))).toBe(false);
  });

  it("limits the latest commits and the changes between two commits to the included paths", async () => {
    const w = world();
    const before = (await w.repo.headSha())!;
    w.push({ "docs/new.md": "n\n" });
    git(w.dir, "pull", "-q", "--no-rebase");
    w.push({ "code/other.js": "o\n" });
    git(w.dir, "pull", "-q", "--no-rebase");
    const after = (await w.repo.headSha())!;
    const scope = await w.repo.sparsePaths();
    expect((await w.repo.changesBetween(before, after)).added.sort()).toEqual(["code/other.js", "docs/new.md"]);
    expect((await w.repo.changesBetween(before, after, scope)).added).toEqual(["docs/new.md"]);
    const latest = await w.repo.latestCommits(undefined, scope);
    expect(latest.local?.sha).not.toBe(after);
    expect(latest.remote?.sha).not.toBe(after);
  });

  it("changes the included paths, bringing files in and taking them out", async () => {
    const w = world();
    expect(await w.repo.setSparsePaths(["docs", "code"], false)).toEqual({ added: ["code"], removed: ["README.md"] });
    expect(existsSync(join(w.dir, "code/x.js"))).toBe(true);
    expect(existsSync(join(w.dir, "README.md"))).toBe(false);
    expect(await w.repo.sparsePaths()).toEqual(["docs", "code"]);
    await w.repo.setSparsePaths(["docs"], true);
    expect(existsSync(join(w.dir, "code"))).toBe(false);
  });

  it("refuses to hide a folder that has uncommitted changes, and changes nothing", async () => {
    const w = world();
    write(join(w.dir, "docs/a.md"), "edited"+String.fromCharCode(10));
    await expect(w.repo.setSparsePaths(["README.md"], false)).rejects.toThrow(/^docs has changes that are not committed/);
    expect(await w.repo.sparsePaths()).toEqual(["docs", "README.md"]);
    expect(existsSync(join(w.dir, "docs/a.md"))).toBe(true);
  });

  it("refuses on a repository that is not a partial checkout", async () => {
    const w = world();
    const whole = new NestedRepo({ runner: makeRunner(), queue: new RepoQueue() }, sb!.clone(sb!.path("remote.git"), "whole2"));
    await expect(whole.setSparsePaths(["docs"], false)).rejects.toThrow(/not a partial/);
    void w;
  });
});
