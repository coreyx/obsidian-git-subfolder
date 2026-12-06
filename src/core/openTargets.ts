import { isAbsolute, relative, resolve, sep } from "node:path";
import type { StatusChange } from "../git/parse";

/**
 * Where "show in explorer" and "open note" point. Kept free of Obsidian so the
 * path rules (nothing outside the vault, only Markdown, no deleted files) are
 * tested against plain strings.
 */

/**
 * Absolute path of a managed folder, refusing anything outside the vault.
 * @param vaultAbs Absolute path of the vault.
 * @param folderPath The folder's vault-relative path.
 * @returns the absolute path, or `undefined` if it would leave the vault.
 */
export function folderAbsPath(vaultAbs: string, folderPath: string): string | undefined {
  const abs = resolve(vaultAbs, folderPath);
  const rel = relative(resolve(vaultAbs), abs);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  return abs;
}

/** Where a change's path is relative to. */
export interface NoteContext {
  /** The folder's vault-relative path. */
  folderPath: string;
  /**
   * For a folder shown through the vault repository (subtree), the vault's
   * location inside that repository, since change paths start at the repository
   * root. Leave out for a folder with its own repository, where paths start at the folder.
   */
  repoOffset?: string;
  /** True when change paths start at the repository root rather than at the folder. */
  fromRepoRoot: boolean;
}

/**
 * The vault-relative path of a changed file when it can be opened as a note:
 * a Markdown file that still exists, inside the managed folder.
 * @returns the path, or `undefined` for any other change.
 */
export function noteVaultPath(ctx: NoteContext, change: Pick<StatusChange, "path" | "index" | "worktree" | "kind" | "isSubmodule">): string | undefined {
  if (change.isSubmodule) return undefined;
  // A file removed from the working tree has nothing to open.
  if (change.worktree === "D" || (change.index === "D" && change.worktree === ".")) return undefined;
  if (!/\.md$/i.test(change.path)) return undefined;

  let vaultPath: string;
  if (ctx.fromRepoRoot) {
    const offset = (ctx.repoOffset ?? "").replace(/^\/+|\/+$/g, "");
    if (offset === "") vaultPath = change.path;
    else if (change.path.startsWith(`${offset}/`)) vaultPath = change.path.slice(offset.length + 1);
    else return undefined;
  } else {
    vaultPath = `${ctx.folderPath.replace(/\/+$/, "")}/${change.path}`;
  }
  if (vaultPath.split("/").some((seg) => seg === ".." || seg === "")) return undefined;
  const folder = ctx.folderPath.replace(/\/+$/, "");
  return vaultPath.startsWith(`${folder}/`) ? vaultPath : undefined;
}

/**
 * The vault path of a folder's note: a note inside the folder with the folder's
 * own name (`Agent/Agent.md`), the convention Notebook Navigator uses.
 * @param folderPath The folder's vault-relative path.
 */
export function folderNotePath(folderPath: string): string {
  const clean = folderPath.replace(/\/+$/, "");
  const name = clean.slice(clean.lastIndexOf("/") + 1);
  return `${clean}/${name}.md`;
}
