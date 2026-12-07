import { describe, expect, it } from "vitest";
import { attentionOf, byAttention } from "../src/core/attention";
import type { FolderSnapshot } from "../src/core/store";

/** A snapshot with only the fields that decide attention. */
function snap(path: string, over: Partial<FolderSnapshot> & { files?: Partial<NonNullable<FolderSnapshot["status"]>> } = {}): FolderSnapshot {
  const { files, ...rest } = over;
  return {
    id: path, folder: { id: path, path, mode: "independent" },
    state: { kind: "independent", reasons: [], warnings: [] }, behind: 0, ahead: 0,
    status: { staged: [], unstaged: [], untracked: [], conflicts: [], branch: { behind: 0, ahead: 0 }, ...files } as FolderSnapshot["status"],
    ...rest,
  } as FolderSnapshot;
}

describe("attentionOf", () => {
  it("ranks a problem above conflicts, changes, incoming commits and a quiet folder", () => {
    const err = attentionOf(snap("a", { error: "boom" }));
    const conflict = attentionOf(snap("b", { files: { conflicts: [{ path: "x" }] as never } }));
    const changed = attentionOf(snap("c", { files: { unstaged: [{ path: "x" }] as never } }));
    const ahead = attentionOf(snap("d", { ahead: 2 }));
    const behind = attentionOf(snap("e", { behind: 3 }));
    const quiet = attentionOf(snap("f"));
    expect([err.level, conflict.level, changed.level, ahead.level, behind.level, quiet.level]).toEqual([0, 0, 1, 1, 2, 4]);
    expect(conflict.text).toBe("1 in conflict");
    expect(attentionOf(snap("g", { ahead: 1, behind: 2, files: { untracked: [{ path: "n" }] as never } })).text).toBe("1 changed, 1 to push, 2 behind");
  });

  it("counts only the included folders for a partial checkout, and flags a folder that is not set up", () => {
    expect(attentionOf(snap("p", { behind: 5, behindIncluded: 0 })).level).toBe(4);
    expect(attentionOf(snap("q", { state: { kind: "plain", reasons: [], warnings: [] } })).level).toBe(3);
  });

  it("puts folders that need attention first, then orders by path", () => {
    const order = byAttention([snap("z"), snap("b", { behind: 1 }), snap("a"), snap("m", { error: "x" })]).map((s) => s.folder.path);
    expect(order).toEqual(["m", "b", "a", "z"]);
  });
});
