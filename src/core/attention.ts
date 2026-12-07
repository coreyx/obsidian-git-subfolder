import type { FolderSnapshot } from "./store";

/** How urgently a folder needs the user, lowest number first. */
export type AttentionLevel = 0 | 1 | 2 | 3 | 4;

/** A short, plain description of what is going on in a folder, for lists of many folders. */
export interface Attention {
  /** 0 = a problem or conflict, 1 = changes to commit or push, 2 = new remote commits, 3 = needs setup, 4 = all in step. */
  level: AttentionLevel;
  /** One character that stands for the level, for places too small for words. */
  marker: string;
  /** For example "2 behind, 1 changed". */
  text: string;
}

const MARKERS = ["!", "●", "↓", "?", "✓"] as const;

/**
 * Works out how much a folder needs the user, from its snapshot alone (no Git commands).
 * Used to put folders that need attention first and to label them in lists.
 */
export function attentionOf(snap: FolderSnapshot): Attention {
  const make = (level: AttentionLevel, text: string): Attention => ({ level, marker: MARKERS[level], text });
  const st = snap.status;
  const changed = st ? st.staged.length + st.unstaged.length + st.untracked.length : 0;
  const conflicts = st?.conflicts.length ?? 0;
  if (snap.error) return make(0, "problem reading it");
  if (conflicts > 0) return make(0, `${conflicts} in conflict`);
  if (["exposed", "broken-gitlink", "tracked-and-nested", "missing"].includes(snap.state.kind)) return make(0, snap.state.warnings[0]?.message ?? snap.state.reasons[0] ?? "needs repair");
  if (["not-applicable", "plain"].includes(snap.state.kind)) return make(3, "not set up for syncing");
  const parts: string[] = [];
  const behind = snap.behindIncluded ?? snap.behind;
  if (changed > 0) parts.push(`${changed} changed`);
  if (snap.ahead > 0) parts.push(`${snap.ahead} to push`);
  if (behind > 0) parts.push(`${behind} behind`);
  if (changed > 0 || snap.ahead > 0) return make(1, parts.join(", "));
  if (behind > 0) return make(2, parts.join(", "));
  return make(4, "up to date");
}

/** Orders snapshots with the ones that need attention first, then by path. */
export function byAttention(snaps: readonly FolderSnapshot[]): FolderSnapshot[] {
  return [...snaps].sort((a, b) => attentionOf(a).level - attentionOf(b).level || a.folder.path.localeCompare(b.folder.path));
}
