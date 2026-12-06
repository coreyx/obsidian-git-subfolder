import { rm } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { GitError, UserError } from "../git/errors";
import { assertWritable, type BusyMarker } from "../git/locks";
import { parseStatusV2, type BranchInfo, type StatusChange } from "../git/parse";
import type { RepoQueue } from "../git/queue";
import type { GitRunner, RunResult } from "../git/runner";

/** A folder's repository state, grouped the way the UI shows it. */
export interface RepoStatus {
  branch: BranchInfo;
  /** True once the repository has at least one commit. */
  hasCommits: boolean;
  staged: StatusChange[];
  unstaged: StatusChange[];
  untracked: StatusChange[];
  conflicts: StatusChange[];
}

/** Result of a commit. */
export interface CommitResult {
  sha: string;
}

/** Runs the arguments in chunks so a long file list cannot exceed the command-line limit. */
const CHUNK = 200;

/**
 * Groups parsed porcelain entries into staged, unstaged, untracked and
 * conflicted lists. A file changed in both index and working tree appears in
 * both of the first two lists.
 */
export function groupStatus(changes: readonly StatusChange[]): Pick<RepoStatus, "staged" | "unstaged" | "untracked" | "conflicts"> {
  const out = { staged: [] as StatusChange[], unstaged: [] as StatusChange[], untracked: [] as StatusChange[], conflicts: [] as StatusChange[] };
  for (const c of changes) {
    if (c.kind === "ignored") continue;
    if (c.kind === "untracked") out.untracked.push(c);
    else if (c.kind === "unmerged") out.conflicts.push(c);
    else {
      if (c.index !== ".") out.staged.push(c);
      if (c.worktree !== ".") out.unstaged.push(c);
    }
  }
  return out;
}

/** Shared services every repository object needs. */
export interface RepoDeps {
  runner: GitRunner;
  queue: RepoQueue;
  /** Milliseconds to wait for a lock before giving up. */
  lockWaitMs?: number;
}

/**
 * Everyday operations on a folder's own repository (independent and submodule
 * modes). All writes are serialised per repository and checked for locks;
 * reads take no optional locks so polling never disturbs other tools.
 */
export class NestedRepo {
  /**
   * @param deps Runner and queue.
   * @param dir Absolute path of the folder (its working tree).
   */
  constructor(
    protected readonly deps: RepoDeps,
    readonly dir: string,
  ) {}

  /** Queue key; a separate queue per nested repository. */
  protected get key(): string {
    return `git:${this.dir}`;
  }

  /** Runs a read-only command in this repository. */
  protected read(args: readonly string[], options: { signal?: AbortSignal; allowFailure?: boolean } = {}): Promise<RunResult> {
    return this.deps.runner.run({ cwd: this.dir, args, target: "nested", readOnly: true, ...options });
  }

  /** Runs a writing command: queued, lock-checked, then executed. */
  protected write(
    args: readonly string[],
    options: { stdin?: string; signal?: AbortSignal; timeoutMs?: number | null; allow?: readonly BusyMarker[]; allowFailure?: boolean } = {},
  ): Promise<RunResult> {
    return this.deps.queue.enqueue(this.key, async () => {
      await assertWritable(this.deps.runner, this.dir, { waitMs: this.deps.lockWaitMs, allow: options.allow });
      return this.deps.runner.run({
        cwd: this.dir,
        args,
        target: "nested",
        stdin: options.stdin,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        allowFailure: options.allowFailure,
      });
    });
  }

  /** Current branch, tracking and file status (REQ-4.0.1). */
  async status(signal?: AbortSignal): Promise<RepoStatus> {
    const { stdout } = await this.read(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], { signal });
    const parsed = parseStatusV2(stdout);
    return { branch: parsed.branch, hasCommits: parsed.branch.oid !== undefined, ...groupStatus(parsed.changes) };
  }

  /** Stages the given files, relative to this repository. */
  async stage(files: readonly string[]): Promise<void> {
    for (let i = 0; i < files.length; i += CHUNK) {
      await this.write(["add", "--", ...files.slice(i, i + CHUNK)]);
    }
  }

  /** Stages everything in this repository (safe here: it is the folder's own repository). */
  async stageAll(): Promise<void> {
    await this.write(["add", "-A"]);
  }

  /** Unstages the given files, keeping their working-tree content. Works before the first commit too. */
  async unstage(files: readonly string[]): Promise<void> {
    for (let i = 0; i < files.length; i += CHUNK) {
      await this.write(["reset", "-q", "--", ...files.slice(i, i + CHUNK)], { allowFailure: false });
    }
  }

  /** Unstages everything. */
  async unstageAll(): Promise<void> {
    await this.write(["reset", "-q"]);
  }

  /**
   * Throws away local changes to the given entries. Tracked files are restored
   * from HEAD; untracked files are deleted. The UI must confirm first (REQ-4.0.2).
   */
  async discard(changes: readonly StatusChange[]): Promise<void> {
    const tracked: string[] = [];
    for (const c of changes) {
      if (c.kind === "untracked") await this.deleteInside(c.path);
      else tracked.push(c.path);
    }
    for (let i = 0; i < tracked.length; i += CHUNK) {
      const part = tracked.slice(i, i + CHUNK);
      const hasHead = (await this.read(["rev-parse", "--verify", "-q", "HEAD"], { allowFailure: true })).code === 0;
      if (hasHead) await this.write(["restore", "--source=HEAD", "--staged", "--worktree", "--", ...part]);
      else await this.write(["rm", "-r", "-f", "--cached", "-q", "--", ...part]);
    }
  }

  /** Deletes a file or folder, refusing anything that resolves outside the working tree. */
  private async deleteInside(rel: string): Promise<void> {
    const target = resolve(this.dir, rel);
    if (!target.startsWith(resolve(this.dir) + sep)) throw new UserError("Refusing to delete a path outside the folder.");
    await rm(target, { recursive: true, force: true });
  }

  /**
   * Unified diff of one file.
   * @param staged Show the staged change instead of the working-tree change.
   * @param untracked A new, never-staged file: compared against nothing.
   */
  async diff(file: string, options: { staged?: boolean; untracked?: boolean } = {}): Promise<string> {
    if (options.untracked) {
      // `--no-index` exits 1 when the files differ; that is the normal case here.
      const r = await this.read(["diff", "--no-index", "--no-color", "--", "/dev/null", file], { allowFailure: true });
      return r.stdout;
    }
    const r = await this.read(["diff", "--no-color", ...(options.staged ? ["--cached"] : []), "--", file]);
    return r.stdout;
  }

  /**
   * Whether Git has a name and email to commit with. The plugin never
   * invents or sets one (REQ-11.0.4); it reports and explains.
   */
  async hasIdentity(): Promise<boolean> {
    const r = await this.read(["var", "GIT_COMMITTER_IDENT"], { allowFailure: true });
    return r.code === 0;
  }

  /**
   * Commits the staged changes.
   * @throws UserError for an empty message, GitError `NoIdentity` without a Git identity,
   *   GitError `NothingToCommit` when nothing is staged.
   */
  async commit(message: string, signal?: AbortSignal): Promise<CommitResult> {
    if (message.trim() === "") throw new UserError("Enter a commit message.");
    if (!(await this.hasIdentity())) {
      throw new GitError("NoIdentity", "Git needs your name and email before it can commit.");
    }
    const staged = await this.read(["diff", "--cached", "--quiet"], { allowFailure: true });
    // `diff --cached --quiet` exits 1 when something is staged; a repo with no commits yet also counts as staged-capable.
    const hasHead = (await this.read(["rev-parse", "--verify", "-q", "HEAD"], { allowFailure: true })).code === 0;
    if (staged.code === 0 && hasHead) throw new GitError("NothingToCommit", "Nothing is staged to commit.");
    await this.write(["commit", "-m", message], { signal });
    const sha = (await this.read(["rev-parse", "HEAD"])).stdout.trim();
    return { sha };
  }
}
