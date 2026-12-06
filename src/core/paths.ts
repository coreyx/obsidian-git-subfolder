import { isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Path model. Git reports and expects paths relative to the repository root,
 * which can be above the vault (REQ-1.0.3). This module keeps three notions
 * apart so nobody mixes them up: vault-relative (what the user sees),
 * repo-relative (what Git wants) and absolute (what the file system wants).
 */

/** Where the vault sits inside its parent repository. */
export interface PathModel {
  /** Absolute vault folder. */
  vaultAbs: string;
  /** Absolute repository top-level folder. */
  repoRoot: string;
  /** Posix path from the repository root to the vault, `""` when they are the same folder. */
  offset: string;
}

/** Converts Windows separators to forward slashes. */
export function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Joins posix segments, dropping empty ones and duplicate slashes. */
export function joinPosix(...parts: string[]): string {
  return parts
    .map(toPosix)
    .filter((p) => p.length > 0)
    .join("/")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
}

/** Repo-relative posix path of a vault-relative folder or file. */
export function repoRel(model: PathModel, vaultRelPath: string): string {
  return joinPosix(model.offset, vaultRelPath);
}

/** Absolute path of a vault-relative folder or file. */
export function absFromVault(model: PathModel, vaultRelPath: string): string {
  return resolve(model.vaultAbs, ...toPosix(vaultRelPath).split("/").filter(Boolean));
}

/**
 * Normalises a user-entered or Obsidian-provided vault-relative path:
 * forward slashes, no leading or trailing slash, no `.` segments.
 * @returns `null` when the path escapes the vault (`..`) or is absolute.
 */
export function normalizeVaultPath(p: string): string | null {
  const posix = toPosix(p.trim());
  if (isAbsolute(posix) || /^[A-Za-z]:/.test(posix)) return null;
  const parts = posix.split("/").filter((s) => s !== "" && s !== ".");
  if (parts.includes("..")) return null;
  return parts.join("/");
}

/** True when `child` is `parent` or inside it (both vault-relative, posix). */
export function isInside(parent: string, child: string): boolean {
  const p = toPosix(parent).replace(/\/+$/, "");
  const c = toPosix(child).replace(/\/+$/, "");
  return p === "" || c === p || c.startsWith(p + "/");
}

/** Vault-relative path of an absolute path inside the vault, or `null` when outside. */
export function vaultRelFromAbs(model: PathModel, abs: string): string | null {
  const rel = relative(model.vaultAbs, abs);
  if (rel === "") return "";
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  return toPosix(rel.split(sep).join("/"));
}
