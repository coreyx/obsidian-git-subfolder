import { describe, expect, it } from "vitest";
import { parseRenameStatus, toVaultPath, vaultMoves, type PathContext } from "../src/core/renames";

const z = (...t: string[]) => t.join("\0") + "\0";

describe("parseRenameStatus", () => {
  it("reads renames with their similarity, deletions, additions and edits", () => {
    const c = parseRenameStatus(z("R100", "a.md", "sub/a.md", "R087", "b.md", "b2.md", "D", "gone.md", "A", "new.md", "M", "edited.md"));
    expect(c.renames).toEqual([{ from: "a.md", to: "sub/a.md", similarity: 100 }, { from: "b.md", to: "b2.md", similarity: 87 }]);
    expect(c.deleted).toEqual(["gone.md"]);
    expect(c.added).toEqual(["new.md"]);
    expect(c.modified).toEqual(["edited.md"]);
  });

  it("keeps spaces and non-ASCII names exactly", () => {
    const c = parseRenameStatus(z("R100", "Agent Notes é/a b.md", "Agent Notes é/ü/a b.md"));
    expect(c.renames[0]).toMatchObject({ from: "Agent Notes é/a b.md", to: "Agent Notes é/ü/a b.md" });
  });

  it("treats a copy as an addition, since the original remains", () => {
    const c = parseRenameStatus(z("C100", "a.md", "copy.md"));
    expect(c).toMatchObject({ renames: [], added: ["copy.md"] });
  });

  it("reports a folder move as one rename per file", () => {
    const c = parseRenameStatus(z("R100", "d/a.md", "e/a.md", "R100", "d/b.md", "e/b.md"));
    expect(c.renames.map((r) => r.to)).toEqual(["e/a.md", "e/b.md"]);
  });

  it("copes with empty and truncated output", () => {
    expect(parseRenameStatus("")).toEqual({ renames: [], deleted: [], added: [], modified: [] });
    expect(parseRenameStatus(z("R100", "a.md")).renames).toEqual([]);
    expect(parseRenameStatus(z("D")).deleted).toEqual([]);
  });
});

describe("toVaultPath and vaultMoves", () => {
  const own: PathContext = { folderPath: "Notes/Agent", fromRepoRoot: false };
  const sub: PathContext = { folderPath: "Agent", fromRepoRoot: true, repoOffset: "vault" };

  it("maps a folder with its own repository and a subtree", () => {
    expect(toVaultPath(own, "x/a.md")).toBe("Notes/Agent/x/a.md");
    expect(toVaultPath(sub, "vault/Agent/a.md")).toBe("Agent/a.md");
    expect(toVaultPath(sub, "other/Agent/a.md")).toBeUndefined();
    expect(toVaultPath(sub, "vault/Elsewhere/a.md")).toBeUndefined();
    expect(toVaultPath(own, "../a.md")).toBeUndefined();
  });

  it("keeps moves inside the folder and drops ones that cross its edge", () => {
    const changes = parseRenameStatus(z("R100", "vault/Agent/a.md", "vault/Agent/s/a.md", "R100", "vault/Agent/b.md", "vault/Other/b.md", "D", "vault/Agent/gone.md", "D", "vault/Other/x.md"));
    const { moves, removed } = vaultMoves(changes, sub);
    expect(moves).toEqual([{ from: "Agent/a.md", to: "Agent/s/a.md", similarity: 100 }]);
    expect(removed).toEqual(["Agent/gone.md"]);
  });
});
