import { GitError } from "../git/errors";
import type { ParentGuard } from "../git/guard";
import { parseGitmodules } from "../git/parse";
import type { FolderMode, ManagedFolder, PluginSettings, SubtreeRecord } from "../settings";
import { isInside, normalizeVaultPath, type PathModel } from "./paths";

/** Why a folder cannot be managed, or `null` when it can. */
export type RejectionReason = string | null;

/**
 * Checks whether a vault-relative folder may be managed (REQ-2.0.6, 2.0.7).
 * @param path Candidate folder (already normalized or not).
 * @param existing Folders already managed.
 * @param configDir The vault's config folder name (usually `.obsidian`).
 * @param ignoreId A folder id to ignore, used when re-checking an existing entry.
 */
export function rejectionFor(
  path: string,
  existing: readonly ManagedFolder[],
  configDir = ".obsidian",
  ignoreId?: string,
): RejectionReason {
  const p = normalizeVaultPath(path);
  if (p === null) return "That path is outside the vault.";
  if (p === "") return "The vault root cannot be managed as a folder. Pick a folder inside the vault.";
  const first = p.split("/")[0]!;
  if (first === configDir || isInside(configDir, p)) return "The vault's settings folder cannot be managed.";
  if (first === ".git" || p.split("/").includes(".git")) return "A .git folder cannot be managed.";
  for (const f of existing) {
    if (f.id === ignoreId) continue;
    if (f.path === p) return "That folder is already managed.";
    if (isInside(f.path, p)) return `That folder is inside the managed folder “${f.path}”.`;
    if (isInside(p, f.path)) return `That folder contains the managed folder “${f.path}”.`;
  }
  return null;
}

/**
 * Rejects subtree remotes that carry a password or token in the URL. Storing
 * those would put a secret in the vault's plugin data (REQ-11.0.2).
 * `ssh://git@host/x` and `git@host:x` are fine; `https://user:token@host` is not.
 */
export function remoteHasCredentials(url: string): boolean {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/@]*)@/i.exec(url.trim());
  return !!m && m[1]!.includes(":");
}

/** Generates a stable folder id. */
function newId(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * The list of managed folders, stored inside the plugin settings object.
 * Changing the registry never runs Git (REQ-2.0.4).
 */
export class FolderRegistry {
  /**
   * @param settings Live settings object; mutated in place.
   * @param save Persists settings after a change.
   * @param configDir The vault's config folder name.
   */
  constructor(
    private readonly settings: PluginSettings,
    private readonly save: () => Promise<void>,
    private readonly configDir = ".obsidian",
  ) {}

  /** All managed folders, in the order the user added them. */
  list(): readonly ManagedFolder[] {
    return this.settings.folders;
  }

  /** The folder with this id, if any. */
  get(id: string): ManagedFolder | undefined {
    return this.settings.folders.find((f) => f.id === id);
  }

  /** The managed folder that contains a vault-relative path, if any. */
  containing(path: string): ManagedFolder | undefined {
    return this.settings.folders.find((f) => isInside(f.path, path));
  }

  /**
   * Adds a folder.
   * @throws GitError-free `Error` with a user-readable message when rejected.
   */
  async add(path: string, mode: FolderMode, extra: { subtree?: SubtreeRecord } = {}): Promise<ManagedFolder> {
    const reason = rejectionFor(path, this.settings.folders, this.configDir);
    if (reason) throw new Error(reason);
    if (extra.subtree && remoteHasCredentials(extra.subtree.remote)) {
      throw new Error("The remote address contains a password or token. Remove it and use your Git credential helper or SSH agent instead.");
    }
    const folder: ManagedFolder = { id: newId(), path: normalizeVaultPath(path)!, mode, ...extra };
    this.settings.folders.push(folder);
    await this.save();
    return folder;
  }

  /**
   * Puts a folder back in the list exactly as it was (same id, mode and records), for restoring an archived project.
   * @throws Error with a user-readable message when the path is no longer allowed or the id is taken.
   */
  async restore(folder: ManagedFolder): Promise<ManagedFolder> {
    const reason = rejectionFor(folder.path, this.settings.folders, this.configDir);
    if (reason) throw new Error(reason);
    if (this.get(folder.id)) throw new Error("That folder is already in the list.");
    const copy: ManagedFolder = { ...folder };
    this.settings.folders.push(copy);
    await this.save();
    return copy;
  }

  /** Removes a folder from the list only; no Git state is changed. */
  async remove(id: string): Promise<void> {
    const i = this.settings.folders.findIndex((f) => f.id === id);
    if (i < 0) return;
    this.settings.folders.splice(i, 1);
    await this.save();
  }

  /** Updates fields of a folder (mode, subtree record, exclude record). */
  async update(id: string, patch: Partial<Omit<ManagedFolder, "id" | "path">>): Promise<void> {
    const f = this.get(id);
    if (!f) return;
    Object.assign(f, patch);
    await this.save();
  }

  /**
   * Follows a rename or move done in Obsidian, so the entry keeps pointing at
   * the same folder. Descendants of a renamed managed folder are not managed
   * folders themselves, so only exact matches change.
   */
  async handleRename(oldPath: string, newPath: string): Promise<boolean> {
    const f = this.settings.folders.find((x) => x.path === oldPath);
    if (!f) return false;
    f.path = newPath;
    await this.save();
    return true;
  }
}

/**
 * Finds submodules registered in the parent's `.gitmodules` that live inside
 * the vault, so they can be offered for management at load (REQ-2.0.3).
 * @returns vault-relative paths not already managed.
 */
export async function discoverSubmodules(
  guard: ParentGuard,
  model: PathModel,
  existing: readonly ManagedFolder[],
): Promise<string[]> {
  let out = "";
  try {
    out = (await guard.readQuery(["config", "-f", ".gitmodules", "--null", "--get-regexp", "^submodule\\."], { allowFailure: true })).stdout;
  } catch (e) {
    if (e instanceof GitError) return [];
    throw e;
  }
  const found: string[] = [];
  for (const m of parseGitmodules(out)) {
    if (!m.path) continue;
    let rel: string;
    if (model.offset === "") rel = m.path;
    else if (m.path.startsWith(model.offset + "/")) rel = m.path.slice(model.offset.length + 1);
    else continue;
    if (rejectionFor(rel, existing) === null) found.push(rel);
  }
  return found;
}
