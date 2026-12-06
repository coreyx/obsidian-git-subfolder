import type { FolderSnapshot } from "../core/store";

/** One short line describing a folder: clean, changed, ahead or behind. */
export function statusBarText(snap: FolderSnapshot | undefined): string {
  if (!snap) return "Git Subfolder";
  const st = snap.status;
  const changed = st ? st.staged.length + st.unstaged.length + st.untracked.length + st.conflicts.length : 0;
  const parts: string[] = [];
  if (snap.error) parts.push("problem");
  if (st?.conflicts.length) parts.push("conflicts");
  if (changed > 0) parts.push(`${changed} changed`);
  if (snap.behind > 0) parts.push(`↓${snap.behind}`);
  if (snap.ahead > 0) parts.push(`↑${snap.ahead}`);
  return `${snap.folder.path.split("/").pop()}: ${parts.length ? parts.join(", ") : "clean"}`;
}
