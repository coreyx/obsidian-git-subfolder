import { describe, expect, it } from "vitest";
import { join, resolve } from "node:path";
import { folderAbsPath, folderNotePath, noteVaultPath, type NoteContext } from "../src/core/openTargets";

const change = (path: string, index = ".", worktree = "M", extra: object = {}) => ({ path, index, worktree, kind: "ordinary" as const, isSubmodule: false, ...extra });
const own: NoteContext = { folderPath: "Agent Notes", fromRepoRoot: false };

describe("folderAbsPath", () => {
  const vault = resolve("/vault-root");
  it("joins a folder inside the vault", () => {
    expect(folderAbsPath(vault, "Projects/Agent")).toBe(join(vault, "Projects", "Agent"));
  });
  it("refuses a path that leaves the vault", () => {
    expect(folderAbsPath(vault, "../elsewhere")).toBeUndefined();
    expect(folderAbsPath(vault, "a/../../b")).toBeUndefined();
    expect(folderAbsPath(vault, resolve("/other"))).toBeUndefined();
  });
});

describe("noteVaultPath", () => {
  it("maps a changed note in a folder with its own repository", () => {
    expect(noteVaultPath(own, change("sub/idea.md"))).toBe("Agent Notes/sub/idea.md");
    expect(noteVaultPath(own, change("a.MD", ".", "."))).toBe("Agent Notes/a.MD");
    expect(noteVaultPath(own, change("new.md", ".", ".", { kind: "untracked" }))).toBe("Agent Notes/new.md");
  });

  it("maps a subtree change, which starts at the repository root", () => {
    const sub: NoteContext = { folderPath: "Agent", fromRepoRoot: true, repoOffset: "" };
    expect(noteVaultPath(sub, change("Agent/x.md"))).toBe("Agent/x.md");
    const above: NoteContext = { folderPath: "Agent", fromRepoRoot: true, repoOffset: "vaults/main" };
    expect(noteVaultPath(above, change("vaults/main/Agent/x.md"))).toBe("Agent/x.md");
    expect(noteVaultPath(above, change("other/Agent/x.md"))).toBeUndefined();
  });

  it("only offers notes that exist: not deleted, not another file type, not a submodule", () => {
    expect(noteVaultPath(own, change("gone.md", ".", "D"))).toBeUndefined();
    expect(noteVaultPath(own, change("gone.md", "D", "."))).toBeUndefined();
    expect(noteVaultPath(own, change("pic.png"))).toBeUndefined();
    expect(noteVaultPath(own, change("notes.md", ".", "M", { isSubmodule: true }))).toBeUndefined();
  });

  it("keeps a changed note that is also staged, and a renamed note", () => {
    expect(noteVaultPath(own, change("a.md", "M", "M"))).toBe("Agent Notes/a.md");
    expect(noteVaultPath(own, change("b.md", "R", ".", { kind: "rename" }))).toBe("Agent Notes/b.md");
  });

  it("refuses a path that climbs out of the folder or is outside it", () => {
    expect(noteVaultPath(own, change("../x.md"))).toBeUndefined();
    expect(noteVaultPath(own, change("a/../../x.md"))).toBeUndefined();
    const sub: NoteContext = { folderPath: "Agent", fromRepoRoot: true };
    expect(noteVaultPath(sub, change("Other/x.md"))).toBeUndefined();
    expect(noteVaultPath(sub, change("AgentX/x.md"))).toBeUndefined();
  });
});

describe("folderNotePath", () => {
  it("is the note inside the folder with the folder's name", () => {
    expect(folderNotePath("Agent")).toBe("Agent/Agent.md");
    expect(folderNotePath("Projects/Agent Notes é")).toBe("Projects/Agent Notes é/Agent Notes é.md");
    expect(folderNotePath("Projects/Agent/")).toBe("Projects/Agent/Agent.md");
  });
});
