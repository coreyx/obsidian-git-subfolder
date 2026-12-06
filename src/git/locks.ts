import { join, resolve } from "node:path";
import { access } from "node:fs/promises";
import { GitError } from "./errors";
import type { GitRunner } from "./runner";

/** Names Git uses to mark a repository as busy, relative to the git directory. */
export const BUSY_MARKERS = [
  "index.lock",
  "MERGE_HEAD",
  "rebase-merge",
  "rebase-apply",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
] as const;

/** One of {@link BUSY_MARKERS}. */
export type BusyMarker = (typeof BUSY_MARKERS)[number];

/** True when `path` exists. */
async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Lists which busy markers exist in a repository. Paths come from
 * `git rev-parse --git-path`, so worktrees and submodule gitfiles resolve
 * correctly; nothing is assumed about where `.git` lives.
 * @param runner Shared Git runner.
 * @param repoDir Any directory inside the repository.
 */
export async function findBusyMarkers(runner: GitRunner, repoDir: string): Promise<BusyMarker[]> {
  const args = BUSY_MARKERS.flatMap((m) => ["--git-path", m]);
  const { stdout } = await runner.run({
    cwd: repoDir,
    args: ["rev-parse", ...args],
    target: "other",
    readOnly: true,
  });
  const paths = stdout.split("\n").filter(Boolean);
  const found: BusyMarker[] = [];
  for (let i = 0; i < BUSY_MARKERS.length; i++) {
    const rel = paths[i];
    if (rel && (await exists(resolve(repoDir, rel)))) found.push(BUSY_MARKERS[i]!);
  }
  return found;
}

/** Options for {@link assertWritable}. */
export interface WritableOptions {
  /** Milliseconds to wait before the single retry. Default 750 (REQ-9.0.4). */
  waitMs?: number;
  /**
   * Markers that do not block this particular operation, for example
   * `MERGE_HEAD` when concluding a merge or aborting it.
   */
  allow?: readonly BusyMarker[];
}

/**
 * Stops a write when the repository is busy. Waits briefly and retries once,
 * because another tool's lock is usually short lived, then reports the
 * marker by name. A lock file is never deleted: removing one under a live Git
 * process corrupts the index.
 * @throws GitError of kind `Locked` when the repository is still busy.
 */
export async function assertWritable(
  runner: GitRunner,
  repoDir: string,
  options: WritableOptions = {},
): Promise<void> {
  const allowed = new Set<string>(options.allow ?? []);
  const blocking = async (): Promise<BusyMarker[]> =>
    (await findBusyMarkers(runner, repoDir)).filter((m) => !allowed.has(m));

  let busy = await blocking();
  if (busy.length === 0) return;
  await new Promise((r) => setTimeout(r, options.waitMs ?? 750));
  busy = await blocking();
  if (busy.length === 0) return;

  const names = busy.join(", ");
  throw new GitError(
    "Locked",
    busy.includes("index.lock")
      ? `Another Git process is using this repository (${names}). Wait for it to finish and try again.`
      : `This repository has an unfinished operation (${names}). Finish or abort it first.`,
    names,
  );
}

/** Joins a repository directory and a git-relative path (test and diagnostics helper). */
export function inGitDir(gitDir: string, name: string): string {
  return join(gitDir, name);
}
