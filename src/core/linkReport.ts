import type { VaultMove } from "./renames";

/**
 * Compares the links of the vault before and after a pull and says which ones
 * the pull broke, which now point at a different note, and which can be
 * repaired. Works on plain data so every case is tested without Obsidian; the
 * Obsidian side only collects the data and writes the result.
 */

/** Where a link came from in a note. */
export type LinkKind = "link" | "embed" | "frontmatter";

/** One link in one note, as Obsidian's metadata cache describes it. */
export interface LinkRef {
  /** Vault path of the note that contains the link. */
  source: string;
  /** The link exactly as written, such as `[a](../Agent/a.md)` or `[[a|alias]]`. */
  original: string;
  /** The target part of the link, such as `../Agent/a.md` or `a#heading`. */
  link: string;
  kind: LinkKind;
  /** Offset of `original` in the note's text; `-1` when unknown (frontmatter). */
  start: number;
  /** Vault path the link resolved to; absent when it did not resolve. */
  target?: string;
  /** The shown text, when the link has one. */
  display?: string;
}

/** Why a link needs attention. */
export type ProblemKind = "broken" | "retargeted" | "removed";

/** A link a pull broke or redirected. */
export interface LinkProblem {
  kind: ProblemKind;
  /** The link as it is now, with its note's current path. */
  ref: LinkRef;
  /** Where the link pointed before the pull. */
  was: string;
  /** Where the link should point now, when Git reported a rename. Absent if the target was removed. */
  expected?: string;
  /** Where the link points now, for a link that was redirected to another note. */
  nowPoints?: string;
}

/** A text change that repairs one link. */
export interface Rewrite {
  source: string;
  start: number;
  original: string;
  replacement: string;
  /** The vault path the new link points to. */
  target: string;
}

/** Pairs each link before the pull with the same link after it (same note, same text, same order). */
function pairUp(before: readonly LinkRef[], after: readonly LinkRef[], renamedSource: (p: string) => string): [LinkRef, LinkRef][] {
  const key = (source: string, original: string): string => `${source}\0${original}`;
  const afterBy = new Map<string, LinkRef[]>();
  for (const a of [...after].sort((x, y) => x.start - y.start)) {
    const k = key(a.source, a.original);
    const list = afterBy.get(k);
    if (list) list.push(a);
    else afterBy.set(k, [a]);
  }
  const used = new Map<string, number>();
  const pairs: [LinkRef, LinkRef][] = [];
  for (const b of [...before].sort((x, y) => x.start - y.start)) {
    const k = key(renamedSource(b.source), b.original);
    const i = used.get(k) ?? 0;
    const match = afterBy.get(k)?.[i];
    used.set(k, i + 1);
    if (match) pairs.push([b, match]);
  }
  return pairs;
}

/**
 * Finds the links a pull broke or redirected.
 * @param before Links before the pull (notes in the folder, and notes that linked into it).
 * @param after The same notes' links after the pull, once Obsidian has re-read them.
 * @param moves Renames Git reported, as vault paths.
 * @param removed Files the pull deleted without a rename.
 */
export function diffLinks(before: readonly LinkRef[], after: readonly LinkRef[], moves: readonly VaultMove[], removed: readonly string[]): LinkProblem[] {
  const moved = new Map(moves.map((m) => [m.from, m.to] as const));
  const gone = new Set(removed);
  const problems: LinkProblem[] = [];
  for (const [b, a] of pairUp(before, after, (p) => moved.get(p) ?? p)) {
    // A link that did not resolve before is not something this pull broke.
    if (b.target === undefined) continue;
    const expected = gone.has(b.target) ? undefined : (moved.get(b.target) ?? b.target);
    if (expected !== undefined && a.target === expected) continue;
    if (expected === undefined) {
      problems.push({ kind: "removed", ref: a, was: b.target, nowPoints: a.target });
    } else if (a.target === undefined) {
      problems.push({ kind: "broken", ref: a, was: b.target, expected });
    } else {
      problems.push({ kind: "retargeted", ref: a, was: b.target, expected, nowPoints: a.target });
    }
  }
  return problems;
}

/** Everything the replacement text needs to be written the way the vault's settings say. */
export interface LinkRequest {
  /** Vault path the link should point to. */
  target: string;
  /** Vault path of the note the link is in. */
  source: string;
  /** `#heading` or `#^block` part of the old link, with the `#`, or an empty string. */
  subpath: string;
  /** The text shown for the link, when it had some. */
  display?: string;
  kind: LinkKind;
  /** The old link text, so the new one can keep its style when it matters. */
  original: string;
}

/**
 * Decides the text change for every problem that has a known new place.
 * @param makeLink Writes a link to a note the way the vault is set up (wikilink or Markdown, shortest, relative or absolute); `undefined` skips the link.
 */
export function planRewrites(problems: readonly LinkProblem[], makeLink: (req: LinkRequest) => string | undefined): Rewrite[] {
  const out: Rewrite[] = [];
  for (const p of problems) {
    if (p.expected === undefined || p.ref.start < 0) continue;
    const hash = p.ref.link.indexOf("#");
    const replacement = makeLink({
      target: p.expected, source: p.ref.source, subpath: hash >= 0 ? p.ref.link.slice(hash) : "",
      display: p.ref.display, kind: p.ref.kind, original: p.ref.original,
    });
    if (replacement === undefined || replacement === p.ref.original) continue;
    out.push({ source: p.ref.source, start: p.ref.start, original: p.ref.original, replacement, target: p.expected });
  }
  return out.sort((x, y) => x.source.localeCompare(y.source) || x.start - y.start);
}
