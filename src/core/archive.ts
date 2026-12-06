import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { UserError } from "../git/errors";
import type { GitRunner } from "../git/runner";

/** Where an archive went and what it holds. */
export interface ArchiveResult {
  /** Absolute path of the archived copy. */
  path: string;
  /** Whether the copy contains a usable Git repository. */
  hasRepo: boolean;
  createdAt: string;
}

/** Inputs to {@link archiveFolder}. */
export interface ArchiveOptions {
  runner: GitRunner;
  /** Absolute folder to copy. */
  sourceAbs: string;
  /** Short name used in the archive's folder name. */
  label: string;
  /** Root folder for archives; must be outside every folder in `keepOut`. */
  destRoot: string;
  /** Folders the archive must never be placed inside (the vault and the repository root). */
  keepOut: readonly string[];
  now?: () => Date;
}

/** Default archive location, outside any vault: `<home>/.git-subfolder-backups/<vault name>`. */
export function defaultArchiveRoot(vaultAbs: string): string {
  return join(homedir(), ".git-subfolder-backups", basename(vaultAbs) || "vault");
}

/** True when `child` is `parent` or inside it. */
function isWithin(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Throws unless the archive location is outside the vault and repository, so
 * obsidian-git can never sweep an archive into the vault's history (design D8).
 */
export function assertOutside(dest: string, keepOut: readonly string[]): void {
  for (const k of keepOut) {
    if (isWithin(k, dest)) throw new UserError("The archive location is inside your vault or repository. Choose a folder outside it in the plugin settings.");
  }
}

/** A timestamp safe for folder names, to the second. */
function stamp(d: Date): string {
  return d.toISOString().replace(/[:.]/g, "-").replace("T", "_").replace(/Z$/, "");
}

/**
 * Copies a folder, including its repository, to the archive location.
 *
 * A submodule's `.git` is a file pointing into the vault repository's
 * `.git/modules`. The copy would be useless on its own, so the pointed-to
 * directory is copied in as a real `.git` and `core.worktree` is removed,
 * making the archive a standalone repository.
 */
export async function archiveFolder(opts: ArchiveOptions): Promise<ArchiveResult> {
  assertOutside(opts.destRoot, opts.keepOut);
  const createdAt = (opts.now?.() ?? new Date()).toISOString();
  const dest = join(opts.destRoot, `${stamp(opts.now?.() ?? new Date())}-${opts.label.replace(/[\\/:*?"<>|]/g, "_")}`);
  await mkdir(opts.destRoot, { recursive: true });
  await cp(opts.sourceAbs, dest, { recursive: true, errorOnExist: true, force: false });

  let hasRepo = false;
  const gitEntry = join(opts.sourceAbs, ".git");
  const info = await stat(gitEntry).catch(() => null);
  if (info?.isDirectory()) hasRepo = true;
  else if (info?.isFile()) {
    const text = await readFile(gitEntry, "utf8");
    const m = /^gitdir:\s*(.+)$/m.exec(text);
    if (m) {
      const real = resolve(opts.sourceAbs, m[1]!.trim());
      await rm(join(dest, ".git"), { force: true });
      await cp(real, join(dest, ".git"), { recursive: true });
      // Edit the config file directly from outside: with core.worktree still pointing at the
      // original folder, running Git inside the copy would fail before it could fix anything.
      await opts.runner.run({ cwd: opts.destRoot, args: ["config", "-f", join(dest, ".git", "config"), "--unset", "core.worktree"], target: "other", allowFailure: true });
      hasRepo = true;
    }
  }
  await writeFile(join(dest, ".git-subfolder-archive.json"), JSON.stringify({ source: opts.label, createdAt, hasRepo }, null, 2));
  return { path: dest, hasRepo, createdAt };
}
