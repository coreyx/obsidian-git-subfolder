/**
 * Reading what a pull moved, from Git. Obsidian raises no rename event for a
 * file moved outside the app (only a create and a delete), so renames have to
 * come from `git diff -M --name-status -z`, which names the old and new path.
 */

/** A file Git reports as moved or renamed. */
export interface RenameEntry {
  from: string;
  to: string;
  /** Git's similarity score, 0 to 100; 100 means the content did not change. */
  similarity: number;
}

/** What changed between two commits, by path relative to the repository root. */
export interface ChangeSet {
  renames: RenameEntry[];
  deleted: string[];
  added: string[];
  modified: string[];
}

/**
 * Parses `git diff -M --name-status -z` output.
 * A copy is treated as an addition, since the original is still there.
 */
export function parseRenameStatus(output: string): ChangeSet {
  const out: ChangeSet = { renames: [], deleted: [], added: [], modified: [] };
  const tokens = output.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const status = tokens[i];
    if (!status) continue;
    const letter = status[0];
    if (letter === "R" || letter === "C") {
      const from = tokens[i + 1];
      const to = tokens[i + 2];
      i += 2;
      if (!from || !to) break;
      if (letter === "R") out.renames.push({ from, to, similarity: Number.parseInt(status.slice(1), 10) || 0 });
      else out.added.push(to);
      continue;
    }
    const path = tokens[++i];
    if (!path) break;
    if (letter === "D") out.deleted.push(path);
    else if (letter === "A") out.added.push(path);
    else out.modified.push(path);
  }
  return out;
}

/** Where a repository path is relative to, for one managed folder. */
export interface PathContext {
  /** The folder's vault-relative path. */
  folderPath: string;
  /** True when paths start at the repository root (a subtree), not at the folder. */
  fromRepoRoot: boolean;
  /** The vault's location inside that repository; only used when `fromRepoRoot`. */
  repoOffset?: string;
}

/**
 * Maps a repository path to a vault-relative path inside the managed folder.
 * @returns the vault path, or `undefined` if it is outside the folder or tries to leave it.
 */
export function toVaultPath(ctx: PathContext, repoPath: string): string | undefined {
  let vaultPath: string;
  if (ctx.fromRepoRoot) {
    const offset = (ctx.repoOffset ?? "").replace(/^\/+|\/+$/g, "");
    if (offset === "") vaultPath = repoPath;
    else if (repoPath.startsWith(`${offset}/`)) vaultPath = repoPath.slice(offset.length + 1);
    else return undefined;
  } else {
    vaultPath = `${ctx.folderPath.replace(/\/+$/, "")}/${repoPath}`;
  }
  if (vaultPath.split("/").some((seg) => seg === ".." || seg === "")) return undefined;
  const folder = ctx.folderPath.replace(/\/+$/, "");
  return vaultPath.startsWith(`${folder}/`) ? vaultPath : undefined;
}

/** A move in vault terms. */
export interface VaultMove {
  from: string;
  to: string;
  similarity: number;
}

/**
 * Renames and removals of a change set, as vault paths inside the folder. A rename
 * out of or into the folder from outside it is dropped, since the plugin cannot see the other side.
 */
export function vaultMoves(changes: ChangeSet, ctx: PathContext): { moves: VaultMove[]; removed: string[] } {
  const moves: VaultMove[] = [];
  for (const r of changes.renames) {
    const from = toVaultPath(ctx, r.from);
    const to = toVaultPath(ctx, r.to);
    if (from && to) moves.push({ from, to, similarity: r.similarity });
  }
  const removed = changes.deleted.map((p) => toVaultPath(ctx, p)).filter((p): p is string => !!p);
  return { moves, removed };
}
