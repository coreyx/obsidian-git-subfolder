import type { LinkRef } from "./linkReport";

/** A link in a shared folder that points at a file outside it. */
export interface OutboundLink {
  /** Vault path of the note that holds the link. */
  source: string;
  /** The link as written. */
  original: string;
  /** Vault path of the outside file it points at. */
  target: string;
  /** Offset of the link in the note, or `-1` when unknown. */
  start: number;
}

/** True when `path` is inside `folder` (a folder named `Agent` does not contain `Agent2/x.md`). */
export function isInside(folder: string, path: string): boolean {
  return path.startsWith(`${folder.replace(/\/+$/, "")}/`);
}

/**
 * Picks out the links that leave a managed folder. Others who receive the
 * repository will not have the outside file, so such a link breaks for them.
 * Only notes inside the folder are considered, and only links that resolved
 * to a real file: web addresses and unresolved links are not outbound links.
 * @param refs Links of notes, from Obsidian's metadata cache.
 * @param folder Vault path of the managed folder.
 */
export function findOutbound(refs: readonly LinkRef[], folder: string): OutboundLink[] {
  const out: OutboundLink[] = [];
  for (const r of refs) {
    if (!isInside(folder, r.source) || !r.target || isInside(folder, r.target)) continue;
    out.push({ source: r.source, original: r.original, target: r.target, start: r.start });
  }
  return out;
}

/** A stable text for a set of outbound links, so a notice is shown only when the set changes. */
export function outboundKey(links: readonly OutboundLink[]): string {
  return links.map((l) => `${l.original}>${l.target}`).sort().join("\n");
}
