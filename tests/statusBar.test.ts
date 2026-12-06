import { describe, expect, it } from "vitest";
import type { FolderSnapshot } from "../src/core/store";
import { statusBarText } from "../src/ui/statusBar";

/** A minimal snapshot with just what the status bar reads. */
function snap(over: Partial<FolderSnapshot> & { changed?: number }): FolderSnapshot {
  const change = { path: "a.md", index: ".", worktree: "M", kind: "ordinary", isSubmodule: false } as const;
  return {
    id: "1", folder: { id: "1", path: "Notes/Agent", mode: "independent" }, state: { kind: "independent", reasons: [], warnings: [] },
    behind: 0, ahead: 0,
    status: { branch: { head: "main", behind: 0, ahead: 0 }, hasCommits: true, staged: [], unstaged: Array.from({ length: over.changed ?? 0 }, () => ({ ...change })), untracked: [], conflicts: [] },
    ...over,
  } as FolderSnapshot;
}

describe("statusBarText", () => {
  it("says clean, changed, ahead and behind in words and numbers", () => {
    expect(statusBarText(undefined)).toBe("Git Subfolder");
    expect(statusBarText(snap({}))).toBe("Agent: clean");
    expect(statusBarText(snap({ changed: 2, behind: 3, ahead: 1 }))).toBe("Agent: 2 changed, ↓3, ↑1");
    expect(statusBarText(snap({ error: "boom" }))).toBe("Agent: problem");
  });
});
