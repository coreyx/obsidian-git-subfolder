import { afterEach, describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dropPhantomChanges, NestedRepo } from "../src/core/repo";
import type { StatusChange } from "../src/git/parse";
import { RepoQueue } from "../src/git/queue";
import { Sandbox, git, makeRunner, write } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());

/**
 * A repository where `git status` also reports `note.md` as modified although
 * `git diff` finds nothing. The stuck state is what Git leaves behind on some
 * Windows setups (a stale size in the index with `core.autocrlf` on) and cannot be
 * recreated reliably in a throwaway repository, so the status text is added to.
 */
function phantomRepo(extra: (dir: string) => void = () => undefined, failDiff = false) {
  sb = new Sandbox();
  const dir = sb.path("agent");
  write(join(dir, "note.md"), "one\ntwo\n");
  write(join(dir, "other.md"), "x\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  extra(dir);
  const repo = new NestedRepo({ runner: makeRunner(), queue: new RepoQueue(), lockWaitMs: 20 }, dir);
  const target = repo as unknown as { read: (args: readonly string[], options?: unknown) => Promise<{ stdout: string }> };
  const original = target.read.bind(repo);
  const hash = git(dir, "rev-parse", "HEAD:note.md");
  target.read = async (args, options) => {
    if (args[0] === "diff" && failDiff) throw new Error("boom");
    const res = await original(args, options);
    if (args[0] !== "status") return res;
    return { ...res, stdout: `${res.stdout}1 .M N... 100644 100644 100644 ${hash} ${hash} note.md\0` };
  };
  return { dir, repo };
}

const ordinary = (path: string, index = ".", worktree = "M"): StatusChange => ({ path, index, worktree, kind: "ordinary", isSubmodule: false });

describe("dropPhantomChanges", () => {
  it("drops an unstaged entry git diff does not list, and keeps one it does", () => {
    const out = dropPhantomChanges([ordinary("a.md"), ordinary("b.md")], new Set(["b.md"]));
    expect(out.map((c) => c.path)).toEqual(["b.md"]);
  });

  it("keeps the staged side of a file whose working-tree side is phantom", () => {
    const out = dropPhantomChanges([ordinary("a.md", "M", "M")], new Set());
    expect(out).toEqual([ordinary("a.md", "M", ".")]);
  });

  it("never touches untracked, conflicted, renamed or submodule entries, or purely staged ones", () => {
    const others: StatusChange[] = [
      { path: "u.md", index: ".", worktree: ".", kind: "untracked", isSubmodule: false },
      { path: "c.md", index: "U", worktree: "U", kind: "unmerged", isSubmodule: false },
      { path: "r.md", orig: "q.md", index: "R", worktree: "M", kind: "rename", isSubmodule: false },
      { path: "sub", index: ".", worktree: "M", kind: "ordinary", isSubmodule: true },
      ordinary("s.md", "A", "."),
    ];
    expect(dropPhantomChanges(others, new Set())).toEqual(others);
  });
});

describe("NestedRepo status with a stale index (ignore-phantom-changes)", () => {
  it("hides the phantom note, and reports a clean folder", async () => {
    const { repo } = phantomRepo();
    const st = await repo.status();
    expect([...st.unstaged, ...st.staged, ...st.untracked, ...st.conflicts]).toEqual([]);
  });

  it("still lists a real edit, a deletion and a new file next to the phantom one", async () => {
    const { repo } = phantomRepo((dir) => {
      writeFileSync(join(dir, "other.md"), "changed\n");
      write(join(dir, "new.md"), "n\n");
    });
    const st = await repo.status();
    expect(st.unstaged.map((c) => c.path)).toEqual(["other.md"]);
    expect(st.untracked.map((c) => c.path)).toEqual(["new.md"]);
  });

  it("still lists a deleted file and a staged change", async () => {
    const { dir, repo } = phantomRepo();
    git(dir, "rm", "-q", "other.md");
    const st = await repo.status();
    expect(st.staged.map((c) => c.path)).toEqual(["other.md"]);
    expect(st.unstaged).toEqual([]);
  });

  it("shows what git said when the extra check fails, rather than hiding anything", async () => {
    const { repo } = phantomRepo(() => undefined, true);
    const st = await repo.status();
    expect(st.unstaged.map((c) => c.path)).toEqual(["note.md"]);
  });

  it("makes no change to the repository", async () => {
    const { dir, repo } = phantomRepo();
    const before = git(dir, "status", "--porcelain=v2") + git(dir, "ls-files", "--debug");
    await repo.status();
    expect(git(dir, "status", "--porcelain=v2") + git(dir, "ls-files", "--debug")).toBe(before);
  });
});
