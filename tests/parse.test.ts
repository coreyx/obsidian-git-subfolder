import { describe, expect, it } from "vitest";
import {
  LOG_FORMAT,
  parseGitmodules,
  parseLeftRight,
  parseLog,
  parseLsFilesStage,
  parseNameStatus,
  parseStatusV2,
  parseSubmoduleStatus,
} from "../src/git/parse";

const SHA = "a".repeat(40);

describe("parseStatusV2", () => {
  it("reads branch headers, ahead/behind and ordinary changes", () => {
    const out = [
      `# branch.oid ${SHA}`,
      "# branch.head main",
      "# branch.upstream origin/main",
      "# branch.ab +2 -1",
      `1 .M N... 100644 100644 100644 ${SHA} ${SHA} notes/plan.md`,
      `1 A. N... 000000 100644 100644 ${SHA} ${SHA} new file.md`,
      "? untracked é.md",
      "",
    ].join("\0");
    const s = parseStatusV2(out);
    expect(s.branch).toMatchObject({ head: "main", upstream: "origin/main", ahead: 2, behind: 1, detached: false });
    expect(s.changes.map((c) => [c.path, c.index, c.worktree, c.kind])).toEqual([
      ["notes/plan.md", ".", "M", "ordinary"],
      ["new file.md", "A", ".", "ordinary"],
      ["untracked é.md", "?", "?", "untracked"],
    ]);
  });

  it("detects detached HEAD and an initial branch", () => {
    const s = parseStatusV2(["# branch.oid (initial)", "# branch.head (detached)", ""].join("\0"));
    expect(s.branch.detached).toBe(true);
    expect(s.branch.oid).toBeUndefined();
  });

  it("consumes the original path of a rename", () => {
    const out = [`2 R. N... 100644 100644 100644 ${SHA} ${SHA} R100 new name.md`, "old name.md", "? z.md", ""].join("\0");
    const s = parseStatusV2(out);
    expect(s.changes[0]).toMatchObject({ kind: "rename", path: "new name.md", orig: "old name.md" });
    expect(s.changes[1]?.path).toBe("z.md");
  });

  it("reads unmerged entries and flags a submodule entry", () => {
    const out = [
      `u UU N... 100644 100644 100644 100644 ${SHA} ${SHA} ${SHA} conflict.md`,
      `1 .M S.M. 160000 160000 160000 ${SHA} ${SHA} agent`,
      "",
    ].join("\0");
    const s = parseStatusV2(out);
    expect(s.changes[0]).toMatchObject({ kind: "unmerged", path: "conflict.md" });
    expect(s.changes[1]).toMatchObject({ isSubmodule: true });
  });

  it("marks entries whose submodule field starts with S", () => {
    const out = `1 .M SCM. 160000 160000 160000 ${SHA} ${SHA} agent\0`;
    expect(parseStatusV2(out).changes[0]?.isSubmodule).toBe(true);
  });

  it("returns empty results for empty output", () => {
    expect(parseStatusV2("").changes).toEqual([]);
  });
});

describe("parseLeftRight", () => {
  it("reads both counts", () => {
    expect(parseLeftRight("3\t5\n")).toEqual({ left: 3, right: 5 });
  });
  it("defaults to zero", () => {
    expect(parseLeftRight("")).toEqual({ left: 0, right: 0 });
  });
});

describe("parseSubmoduleStatus", () => {
  it("handles clean, uninitialized, modified and conflicted lines", () => {
    const out = [
      ` ${SHA} agent (heads/main)`,
      `-${SHA} other path`,
      `+${SHA} third (v1-2-gabc)`,
      `U${"0".repeat(40)} fourth`,
      "",
    ].join("\n");
    const r = parseSubmoduleStatus(out);
    expect(r.map((x) => x.path)).toEqual(["agent", "other path", "third", "fourth"]);
    expect(r.map((x) => [x.uninitialized, x.modified, x.conflicted])).toEqual([
      [false, false, false],
      [true, false, false],
      [false, true, false],
      [false, false, true],
    ]);
  });
});

describe("parseGitmodules", () => {
  it("groups variables by submodule name, including names with dots", () => {
    const out = [
      "submodule.agent.path\nagent",
      "submodule.agent.url\nhttps://example.com/a.git",
      "submodule.my.dotted.name.path\nsub/dir",
      "submodule.my.dotted.name.branch\ndevelop",
      "",
    ].join("\0");
    expect(parseGitmodules(out)).toEqual([
      { name: "agent", path: "agent", url: "https://example.com/a.git" },
      { name: "my.dotted.name", path: "sub/dir", branch: "develop" },
    ]);
  });
});

describe("parseLog", () => {
  it("parses records separated by the unit separators", () => {
    expect(LOG_FORMAT).toContain("%x1f");
    const out = `${SHA}\x1fAgent\x1f1700000000\x1fAdd note\x1e\n${"b".repeat(40)}\x1fMe\x1f1700000100\x1fFix: a|b\x1e`;
    const r = parseLog(out);
    expect(r).toHaveLength(2);
    expect(r[1]).toEqual({ sha: "b".repeat(40), author: "Me", time: 1700000100, subject: "Fix: a|b" });
  });
  it("returns nothing for empty output", () => {
    expect(parseLog("")).toEqual([]);
  });
});

describe("parseNameStatus", () => {
  it("handles add, modify, delete and rename", () => {
    const out = ["A", "a.md", "M", "dir/b c.md", "D", "gone.md", "R100", "old.md", "new.md", ""].join("\0");
    expect(parseNameStatus(out)).toEqual([
      { status: "A", path: "a.md" },
      { status: "M", path: "dir/b c.md" },
      { status: "D", path: "gone.md" },
      { status: "R", orig: "old.md", path: "new.md" },
    ]);
  });
});

describe("parseLsFilesStage", () => {
  it("recognises gitlinks and paths with spaces", () => {
    const out = [`160000 ${SHA} 0\tagent`, `100644 ${SHA} 0\tmy note.md`, ""].join("\0");
    expect(parseLsFilesStage(out)).toEqual([
      { mode: "160000", sha: SHA, stage: 0, path: "agent" },
      { mode: "100644", sha: SHA, stage: 0, path: "my note.md" },
    ]);
  });
});
