import { GitError } from "./errors";
import { assertWritable, type BusyMarker } from "./locks";
import type { RepoQueue } from "./queue";
import type { GitRunner, RunResult } from "./runner";

/**
 * The parent ("vault") repository is the user's backup, so the plugin may only
 * touch it through the narrow, path-scoped operations in this file (design D2).
 * Nothing else in the code base spawns Git against the parent. As a backstop,
 * every parent command is also checked against a deny list before it runs.
 */

/** Verbs that only read; allowed anywhere, always with `--no-optional-locks`. */
const READ_VERBS = new Set([
  "status", "ls-files", "rev-parse", "log", "diff", "show", "rev-list", "cat-file",
  "check-ignore", "ls-remote", "config", "for-each-ref", "branch", "describe", "remote",
  "symbolic-ref", "ls-tree", "merge-base", "var", "version",
]);

/** Verbs that are never allowed against the parent, whatever the arguments. */
const FORBIDDEN_VERBS = new Set(["reset", "clean", "stash", "rebase", "checkout", "switch", "merge", "pull", "cherry-pick", "revert", "am", "gc", "prune", "filter-branch", "update-index"]);

/** Path scope for a parent command: the managed folder and any extra exact paths. */
export interface Scope {
  /** Folder path relative to the repository root, forward slashes. */
  folder: string;
  /** Additional exact paths that this operation may touch (for example `.gitmodules`). */
  extra?: readonly string[];
}

/** True when `path` is the scope folder or inside it, or one of the extra paths. */
function inScope(path: string, scope: Scope): boolean {
  const p = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const f = scope.folder.replace(/\/+$/, "");
  if (p === f || p.startsWith(f + "/")) return true;
  return (scope.extra ?? []).includes(p);
}

/** Strips global options (`-c k=v`, `-C dir`, `--no-optional-locks`) and returns the verb and its arguments. */
function splitVerb(args: readonly string[]): { verb: string; rest: string[] } {
  let i = 0;
  while (i < args.length) {
    const a = args[i]!;
    if (a === "-c" || a === "-C") i += 2;
    else if (a.startsWith("--") && !a.includes("=") && a === "--no-optional-locks") i += 1;
    else if (a.startsWith("-")) i += 1;
    else break;
  }
  return { verb: args[i] ?? "", rest: args.slice(i + 1) };
}

/** Throws a `Blocked` error with a reason that names the rule. */
function block(reason: string, args: readonly string[]): never {
  throw new GitError("Blocked", `Blocked to protect the vault repository: ${reason}`, reason, args);
}

/**
 * Checks a parent-repository command against the deny list and the path scope.
 * This is the backstop; the typed operations below already build safe commands.
 * @throws GitError of kind `Blocked` when the command is not allowed.
 */
export function assertAllowedOnParent(args: readonly string[], scope: Scope): void {
  const { verb, rest } = splitVerb(args);
  if (!verb) block("empty command", args);
  // Abandoning an unfinished merge is the one use of `merge` we allow; it never creates history.
  if (verb === "merge" && rest.length === 1 && rest[0] === "--abort") return;
  if (FORBIDDEN_VERBS.has(verb)) block(`'${verb}' is never run on the vault repository`, args);
  if (READ_VERBS.has(verb)) return;

  const dashdash = rest.indexOf("--");
  const afterDashes = dashdash >= 0 ? rest.slice(dashdash + 1) : [];
  const flags = dashdash >= 0 ? rest.slice(0, dashdash) : rest;
  const hasFlag = (...names: string[]): boolean => flags.some((f) => names.includes(f));
  const requireScopedPaths = (what: string): void => {
    if (afterDashes.length === 0) block(`${what} needs explicit paths after '--'`, args);
    for (const p of afterDashes) {
      if (p === "." || p === "*" || p === ":/" || p.startsWith(":") || !inScope(p, scope)) {
        block(`${what} may only touch '${scope.folder}' (got '${p}')`, args);
      }
    }
  };

  switch (verb) {
    case "add":
      if (hasFlag("-A", "--all", "-u", "--update", "-a")) block("'add' may not use -A, --all or -u", args);
      requireScopedPaths("add");
      return;
    case "restore":
      requireScopedPaths("restore");
      return;
    case "rm":
      requireScopedPaths("rm");
      return;
    case "commit": {
      if (hasFlag("-a", "--all", "--amend")) block("'commit' may not use -a, --all or --amend", args);
      if (!hasFlag("--only", "-o")) block("'commit' must use --only so other staged files are left alone", args);
      const fromFile = flags.some((f) => f.startsWith("--pathspec-from-file"));
      if (!fromFile) requireScopedPaths("commit");
      return;
    }
    case "submodule": {
      const sub = rest.find((r) => !r.startsWith("-")) ?? "";
      if (hasFlag("--all")) block("'submodule' may not use --all", args);
      if (["deinit", "update", "sync", "absorbgitdirs"].includes(sub)) requireScopedPaths(`submodule ${sub}`);
      else if (!["add", "status", "init"].includes(sub)) block(`'submodule ${sub}' is not allowed`, args);
      return;
    }
    case "subtree": {
      const prefix = rest.find((r) => r.startsWith("--prefix="));
      if (!prefix) block("'subtree' needs --prefix", args);
      if (!inScope(prefix.slice("--prefix=".length), scope)) block(`'subtree' prefix must be '${scope.folder}'`, args);
      return;
    }
    default:
      block(`'${verb}' is not an allowed operation on the vault repository`, args);
  }
}

/** Shared dependencies of {@link ParentGuard}. */
export interface GuardConfig {
  runner: GitRunner;
  queue: RepoQueue;
  /** Absolute path of the parent repository's top-level directory. */
  repoRoot: string;
  /** Milliseconds to wait for a lock before giving up. Default 750. */
  lockWaitMs?: number;
}

/** Options for a write through the guard. */
interface WriteOptions {
  scope: Scope;
  stdin?: string;
  signal?: AbortSignal;
  timeoutMs?: number | null;
  /** Busy markers that do not block this write (for example concluding a merge). */
  allow?: readonly BusyMarker[];
}

/**
 * The only way to run Git against the parent repository. Every method builds
 * its own arguments around the managed folder's path, takes the repository's
 * write queue, checks for locks, and logs the command as `target: "parent"`.
 */
export class ParentGuard {
  /** @param cfg Runner, queue and repository location. */
  constructor(private readonly cfg: GuardConfig) {}

  /** Queue key shared by every write to this repository. */
  private get key(): string {
    return `git:${this.cfg.repoRoot}`;
  }

  /**
   * Runs a read-only Git query against the parent. Only read verbs are
   * accepted, and no optional locks are taken, so polling never blocks
   * obsidian-git or the user's own Git commands.
   */
  async readQuery(
    args: readonly string[],
    options: { signal?: AbortSignal; allowFailure?: boolean } = {},
  ): Promise<RunResult> {
    const { verb } = splitVerb(args);
    if (!READ_VERBS.has(verb)) block(`'${verb}' is not a read-only query`, args);
    return this.cfg.runner.run({
      cwd: this.cfg.repoRoot,
      args,
      target: "parent",
      readOnly: true,
      signal: options.signal,
      allowFailure: options.allowFailure ?? false,
    });
  }

  /** `git status` for one folder, as porcelain v2 with branch headers (NUL separated). */
  async status(folder: string, signal?: AbortSignal): Promise<string> {
    const r = await this.readQuery(
      ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--", folder],
      { signal },
    );
    return r.stdout;
  }

  /** Stages exactly the given paths (all inside the folder). */
  async stagePaths(folder: string, paths: readonly string[]): Promise<void> {
    this.checkPaths(folder, paths);
    await this.write(["add", "--", ...paths], { scope: { folder } });
  }

  /** Unstages exactly the given paths, leaving the working tree alone. */
  async unstagePaths(folder: string, paths: readonly string[]): Promise<void> {
    this.checkPaths(folder, paths);
    await this.write(["restore", "--staged", "--", ...paths], { scope: { folder } });
  }

  /** Discards changes to exactly the given paths, restoring them from HEAD. */
  async restorePaths(folder: string, paths: readonly string[]): Promise<void> {
    this.checkPaths(folder, paths);
    await this.write(["restore", "--source=HEAD", "--staged", "--worktree", "--", ...paths], { scope: { folder } });
  }

  /**
   * Commits exactly the given paths. `--only` with an explicit list means
   * anything else staged in the parent (by obsidian-git or the user) stays
   * staged and out of this commit (design D3). The list travels on stdin,
   * NUL separated, so odd file names cannot break the command line.
   */
  async commitPaths(folder: string, message: string, paths: readonly string[], extra: readonly string[] = []): Promise<void> {
    const all = [...paths, ...extra];
    if (all.length === 0) throw new GitError("NothingToCommit", "Nothing is staged to commit.");
    this.checkPaths(folder, paths, extra);
    await this.write(
      ["commit", "-m", message, "--only", "--pathspec-from-file=-", "--pathspec-file-nul"],
      { scope: { folder, extra }, stdin: all.join("\0") },
    );
  }

  /** Abandons an unfinished merge in the parent (for example a conflicted subtree pull). */
  async abortMerge(folder: string): Promise<void> {
    await this.write(["merge", "--abort"], { scope: { folder }, allow: ["MERGE_HEAD"] });
  }

  /**
   * Removes a path from the parent's index only; files on disk are untouched.
   * `-f` is needed when a gitlink was staged but never committed, and is safe
   * with `--cached`, which never touches the working tree.
   */
  async removeFromIndex(folder: string, path: string): Promise<void> {
    this.checkPaths(folder, [path]);
    await this.write(["rm", "-r", "--cached", "-f", "--ignore-unmatch", "-q", "--", path], { scope: { folder } });
  }

  /**
   * Runs a vetted write command (used by the submodule and subtree operations
   * defined in later modules, which build their own scoped arguments).
   */
  async scopedWrite(args: readonly string[], options: WriteOptions): Promise<RunResult> {
    return this.write(args, options);
  }

  /** Rejects any path outside the folder (and the declared extras) before a command is built. */
  private checkPaths(folder: string, paths: readonly string[], extra: readonly string[] = []): void {
    const scope: Scope = { folder, extra };
    for (const p of paths) {
      if (!inScope(p, scope)) block(`path '${p}' is outside '${folder}'`, [p]);
    }
  }

  /** Deny-list check, queue, lock check, then run. */
  private async write(args: readonly string[], options: WriteOptions): Promise<RunResult> {
    assertAllowedOnParent(args, options.scope);
    return this.cfg.queue.enqueue(this.key, async () => {
      await assertWritable(this.cfg.runner, this.cfg.repoRoot, {
        waitMs: this.cfg.lockWaitMs,
        allow: options.allow,
      });
      return this.cfg.runner.run({
        cwd: this.cfg.repoRoot,
        args,
        target: "parent",
        stdin: options.stdin,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
      });
    });
  }
}
