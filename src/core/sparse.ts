/**
 * Partial folders: a managed folder that holds only chosen folders and files of
 * a remote repository, using Git's sparse checkout in pattern mode. These are
 * pure helpers; running Git is done elsewhere.
 */

/** The folders of the spec-driven workflow, offered as one checkbox so they come along when a repository has them. */
export const SPECDEVSHIP_FOLDERS = ["spec", "analysis", "investigations", "pre-production"] as const;

/** A cleaned list of entries and a message for each one that was refused. */
export interface SparseParse {
  paths: string[];
  problems: string[];
}

/** Characters Git would read as pattern syntax; none of them is allowed in a name. */
const PATTERN_CHARS = /[*?[\]\\]/;

/** Why one entry is not allowed, or `undefined` when it is fine. */
function problemWith(entry: string): string | undefined {
  if (PATTERN_CHARS.test(entry)) return `${entry}: wildcards and backslashes are not allowed`;
  if (/^[!#:]/.test(entry)) return `${entry}: cannot start with ! # or :`;
  if (/[\u0000-\u001f]/.test(entry)) return `${entry}: contains a control character`;
  for (const seg of entry.split("/")) {
    if (seg === "" || seg === "." || seg === "..") return `${entry}: use a plain path such as docs or docs/guide`;
    if (seg.toLowerCase() === ".git") return `${entry}: the .git folder cannot be included`;
  }
  return undefined;
}

/**
 * Reads what the user typed: folders and files, one per line or separated by commas.
 * Entries are trimmed, a leading or trailing `/` is dropped, duplicates are removed,
 * and an entry inside another listed entry is dropped because the outer one covers it.
 */
export function normalizeSparsePaths(text: string): SparseParse {
  const problems: string[] = [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of text.split(/[\n,]/)) {
    const entry = raw.trim().replace(/^\/+/, "").replace(/\/+$/, "");
    if (!entry) continue;
    const bad = problemWith(entry);
    if (bad) { problems.push(bad); continue; }
    if (!seen.has(entry)) { seen.add(entry); clean.push(entry); }
  }
  const paths = clean.filter((p) => !clean.some((o) => o !== p && p.startsWith(`${o}/`)));
  return { paths, problems };
}

/**
 * The pattern lines to give `git sparse-checkout set --no-cone`. Each is anchored
 * to the repository root and has no trailing slash, so it matches a file or a
 * folder alike. A pattern for something the repository does not have yet matches
 * nothing, and starts matching when it appears.
 */
export function sparsePatterns(paths: readonly string[], includeSpecDevShip: boolean): string[] {
  const all = [...paths];
  if (includeSpecDevShip) for (const f of SPECDEVSHIP_FOLDERS) if (!all.includes(f)) all.push(f);
  return all.map((p) => `/${p}`);
}

/** Reads `git sparse-checkout list` into repository paths, ignoring anything that is not a plain path. */
export function parseSparseList(output: string): string[] {
  const out: string[] = [];
  for (const line of output.split("\n")) {
    const p = line.trim().replace(/^\/+/, "").replace(/\/+$/, "");
    if (p && !PATTERN_CHARS.test(p) && !p.startsWith("!") && !out.includes(p)) out.push(p);
  }
  return out;
}

/** Separates a list read back from Git into the user's own entries and whether the SpecDevShip folders are on. */
export function splitSparse(paths: readonly string[]): { entries: string[]; specdevship: boolean } {
  const specdevship = SPECDEVSHIP_FOLDERS.every((f) => paths.includes(f));
  return { entries: specdevship ? paths.filter((p) => !(SPECDEVSHIP_FOLDERS as readonly string[]).includes(p)) : [...paths], specdevship };
}

/** Pathspecs that limit a Git query to these entries, written so a name is never read as an option or wildcard. */
export function pathspecs(paths: readonly string[]): string[] {
  return paths.map((p) => `:(literal)${p}`);
}
