import { rm } from "node:fs/promises";
import { parseRenameStatus, type ChangeSet } from "./renames";
import { resolve, sep } from "node:path";
import { GitError, UserError, classifyStderr, explain } from "../git/errors";
import { assertWritable, findBusyMarkers, type BusyMarker } from "../git/locks";
import { redact } from "../git/log";
import { LOG_FORMAT, parseLog, parseNameStatus, parseStatusV2, type BranchInfo, type CommitSummary, type FileChange, type StatusChange } from "../git/parse";
import type { RepoQueue } from "../git/queue";
import type { GitRunner, RunResult } from "../git/runner";
import type { PullStrategy } from "../settings";
import { parseSparseList, pathspecs, sparsePatterns } from "./sparse";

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

/** Pathspec arguments (after `--`) that limit a history query to a partial checkout's paths; none for a whole one. */
function scopeArgs(scope: readonly string[] | undefined): string[] {
  return scope && scope.length > 0 ? ["--", ...pathspecs(scope)] : [];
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

/**
 * Removes "modified in the working tree" entries that have no change at all.
 * Git can keep listing a file as modified while its content equals the index,
 * for example when a line-ending conversion left a stale size in the index, and
 * it cannot always clear that itself. `git diff` is the arbiter: it compares
 * content, so a file it does not list is not really changed.
 *
 * Only plain tracked entries are touched; renames, conflicts, submodules and
 * untracked files pass through. An entry that is also staged keeps its staged side.
 * @param changes Parsed porcelain entries.
 * @param realPaths Paths `git diff` lists as changed.
 */
export function dropPhantomChanges(changes: readonly StatusChange[], realPaths: ReadonlySet<string>): StatusChange[] {
  const out: StatusChange[] = [];
  for (const c of changes) {
    const phantom = c.kind === "ordinary" && !c.isSubmodule && c.worktree !== "." && !realPaths.has(c.path);
    if (!phantom) out.push(c);
    else if (c.index !== ".") out.push({ ...c, worktree: "." });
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
    options: { stdin?: string; signal?: AbortSignal; timeoutMs?: number | null; allow?: readonly BusyMarker[]; allowFailure?: boolean; env?: Record<string, string> } = {},
  ): Promise<RunResult> {
    return this.deps.queue.enqueue(this.key, async () => {
      // Resolving a merge means staging and committing, so MERGE_HEAD only blocks pull and branch switches.
      await assertWritable(this.deps.runner, this.dir, { waitMs: this.deps.lockWaitMs, allow: options.allow ?? ["MERGE_HEAD"] });
      return this.deps.runner.run({
        cwd: this.dir,
        args,
        target: "nested",
        stdin: options.stdin,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        allowFailure: options.allowFailure,
        env: options.env,
      });
    });
  }

  /** Current branch, tracking and file status (REQ-4.0.1). */
  async status(signal?: AbortSignal): Promise<RepoStatus> {
    const { stdout } = await this.read(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], { signal });
    const parsed = parseStatusV2(stdout);
    let changes = parsed.changes;
    // Only worth a second look when something claims to be modified in the working tree.
    if (changes.some((c) => c.kind === "ordinary" && !c.isSubmodule && c.worktree !== ".")) {
      try {
        const diff = await this.read(["diff", "--name-only", "-z"], { signal });
        changes = dropPhantomChanges(changes, new Set(diff.stdout.split("\0").filter(Boolean)));
      } catch {
        // If the check fails, show what git said rather than hide a real change.
      }
    }
    return { branch: parsed.branch, hasCommits: parsed.branch.oid !== undefined, ...groupStatus(changes) };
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
    // Concluding a merge is a valid commit even when the resolution equals HEAD.
    const merging = (await findBusyMarkers(this.deps.runner, this.dir)).includes("MERGE_HEAD");
    if (staged.code === 0 && hasHead && !merging) throw new GitError("NothingToCommit", "Nothing is staged to commit.");
    await this.write(["commit", "-m", message], { signal, allow: ["MERGE_HEAD"] });
    const sha = (await this.read(["rev-parse", "HEAD"])).stdout.trim();
    return { sha };
  }

  /** Fetches from the remote and prunes deleted branches. Changes no working-tree file. */
  async fetch(signal?: AbortSignal): Promise<void> {
    // Fetch touches refs only, so it needs the queue but not the index-lock check.
    await this.deps.queue.enqueue(this.key, () =>
      this.deps.runner.run({ cwd: this.dir, args: ["fetch", "--prune"], target: "nested", signal, timeoutMs: null }),
    );
  }

  /**
   * Pulls from the upstream branch. Conflicts are reported, never resolved
   * (REQ-4.0.8): the repository is left mid-merge so the user can fix files
   * or abort.
   */
  async pull(strategy: PullStrategy = "merge", signal?: AbortSignal): Promise<PullResult> {
    const status = await this.status(signal);
    if (!status.branch.upstream) throw new GitError("NoUpstream", "This branch has no upstream branch yet.");
    const before = status.hasCommits ? (await this.read(["rev-parse", "HEAD"])).stdout.trim() : undefined;
    const args = strategy === "ff-only" ? ["pull", "--ff-only"] : ["-c", "pull.rebase=false", "pull", "--no-rebase", "--no-edit"];
    const r = await this.write(args, { signal, timeoutMs: null, allowFailure: true, allow: [], env: { GIT_MERGE_AUTOEDIT: "no" } });
    if (r.code !== 0) {
      const after = await this.status(signal);
      if (after.conflicts.length > 0) {
        return { outcome: "conflict", conflicts: after.conflicts.map((c) => c.path), commits: 0, files: [] };
      }
      const kind = classifyStderr(r.stderr + r.stdout);
      throw new GitError(kind, explain(kind), r.stderr || r.stdout, args, r.code);
    }
    const head = (await this.read(["rev-parse", "HEAD"])).stdout.trim();
    if (before === head) return { outcome: "up-to-date", conflicts: [], commits: 0, files: [] };
    const range = before ? `${before}..${head}` : head;
    // Merge commits are bookkeeping; the user wants to know how much work arrived.
    const commits = Number((await this.read(["rev-list", "--count", "--no-merges", range])).stdout.trim()) || 0;
    const files = before ? parseNameStatus((await this.read(["diff", "--name-status", "-z", before, head])).stdout) : [];
    return { outcome: "updated", conflicts: [], commits, files };
  }

  /**
   * Pushes the current branch. Sets the upstream on first push, to the single
   * remote or to `origin`.
   * @returns the number of commits that were ahead before pushing.
   */
  async push(signal?: AbortSignal): Promise<{ pushed: number }> {
    const status = await this.status(signal);
    if (!status.branch.head) throw new UserError("You are not on a branch. Check out a branch before pushing.");
    if (status.branch.upstream) {
      await this.write(["push"], { signal, timeoutMs: null });
      return { pushed: status.branch.ahead };
    }
    const remotes = (await this.read(["remote"])).stdout.split("\n").filter(Boolean);
    if (remotes.length === 0) throw new UserError("This folder has no remote. Add a remote address first.");
    const remote = remotes.includes("origin") ? "origin" : remotes[0]!;
    await this.write(["push", "-u", remote, status.branch.head], { signal, timeoutMs: null });
    return { pushed: status.branch.ahead };
  }

  /**
   * What the upstream has that this branch does not: its commits and the files
   * they change (REQ-14.0.7). Empty when there is no upstream or nothing new.
   */
  async incoming(signal?: AbortSignal, scope?: readonly string[]): Promise<Incoming> {
    const only = scopeArgs(scope);
    const probe = await this.read(["rev-parse", "--verify", "-q", "@{upstream}"], { allowFailure: true, signal });
    if (probe.code !== 0) return { commits: [], files: [] };
    const log = await this.read(["log", `--format=${LOG_FORMAT}`, "HEAD..@{upstream}", ...only], { signal });
    const diff = await this.read(["diff", "--name-status", "-z", "HEAD...@{upstream}", ...only], { signal });
    return { commits: parseLog(log.stdout), files: parseNameStatus(diff.stdout) };
  }

  /** Diff of one incoming file, as the upstream would change it. */
  async incomingDiff(file: string, signal?: AbortSignal): Promise<string> {
    return (await this.read(["diff", "--no-color", "HEAD...@{upstream}", "--", file], { signal })).stdout;
  }

  /** Cancels an unfinished merge. */
  async abortMerge(): Promise<void> {
    await this.write(["merge", "--abort"], { allow: ["MERGE_HEAD"] });
  }

  /** True while a merge is in progress (conflicts to resolve or a merge to conclude). */
  async isMerging(): Promise<boolean> {
    return (await findBusyMarkers(this.deps.runner, this.dir)).includes("MERGE_HEAD");
  }

  /** Local branches with their upstreams, current branch flagged. */
  async branches(): Promise<Branch[]> {
    const { stdout } = await this.read(["for-each-ref", "--format=%(refname:short)%1f%(HEAD)%1f%(upstream:short)", "refs/heads"]);
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [name = "", head = "", upstream = ""] = line.split("\x1f");
        return { name, current: head.trim() === "*", upstream: upstream || undefined };
      });
  }

  /**
   * Switches branch, or creates one. Never forces: if local changes would be
   * overwritten Git refuses and the message says to commit or discard first (REQ-4.0.7).
   */
  async switchBranch(name: string, create = false): Promise<void> {
    await this.write(create ? ["switch", "-c", name] : ["switch", name], { allow: [] });
  }

  /**
   * Checks out a branch, creating a local tracking branch from `origin/<name>`
   * when it does not exist locally. Used to leave a detached HEAD.
   */
  async checkoutTracking(name: string): Promise<void> {
    const local = (await this.read(["rev-parse", "--verify", "-q", `refs/heads/${name}`], { allowFailure: true })).code === 0;
    await this.write(local ? ["switch", name] : ["switch", "--track", `origin/${name}`], { allow: [] });
  }

  /** True when a full ref name (for example `refs/remotes/origin/main`) exists. */
  async refExists(ref: string): Promise<boolean> {
    return (await this.read(["rev-parse", "--verify", "-q", ref], { allowFailure: true })).code === 0;
  }

  /** The branch the remote calls its default (from `origin/HEAD`), or `undefined` when unknown. */
  async originDefaultBranch(): Promise<string | undefined> {
    const r = await this.read(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"], { allowFailure: true });
    const name = r.stdout.trim();
    return r.code === 0 && name.startsWith("origin/") ? name.slice("origin/".length) : undefined;
  }

  /** The commit HEAD points at, or `undefined` before the first commit. */
  async headSha(): Promise<string | undefined> {
    const r = await this.read(["rev-parse", "--verify", "-q", "HEAD"], { allowFailure: true });
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  /**
   * What moved between two commits, read-only. Paths start at this repository's root.
   * Git reports a rename only when it is similar enough, so a heavily edited move shows as a delete and an add.
   */
  async changesBetween(before: string, after: string, scope?: readonly string[]): Promise<ChangeSet> {
    const r = await this.read(["diff", "-M", "--name-status", "-z", before, after, ...scopeArgs(scope)], { allowFailure: true });
    return r.code === 0 ? parseRenameStatus(r.stdout) : { renames: [], deleted: [], added: [], modified: [] };
  }

  /** True when a remote-tracking branch contains the commit (it exists on the remote as far as we last fetched). */
  async isOnRemote(sha: string): Promise<boolean> {
    const r = await this.read(["branch", "-r", "--contains", sha], { allowFailure: true });
    return r.code === 0 && r.stdout.trim() !== "";
  }

  /** Names of configured remotes. */
  async remotes(): Promise<string[]> {
    return (await this.read(["remote"])).stdout.split("\n").filter(Boolean);
  }

  /** The URL of a remote, or `undefined`. */
  async remoteUrl(name: string): Promise<string | undefined> {
    const r = await this.read(["remote", "get-url", name], { allowFailure: true });
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  /**
   * The remote this folder talks to: the one its current branch tracks, else
   * `origin`, else the only remote there is. The address is returned without
   * any credentials, so it is safe to show or turn into a link.
   * @returns the name and cleaned address, or `undefined` when there is no remote.
   */
  async trackedRemote(): Promise<{ name: string; url: string } | undefined> {
    const head = (await this.read(["symbolic-ref", "--short", "-q", "HEAD"], { allowFailure: true })).stdout.trim();
    const names = await this.remotes();
    let name: string | undefined;
    if (head) {
      const configured = (await this.read(["config", "--get", `branch.${head}.remote`], { allowFailure: true })).stdout.trim();
      // "." means the branch tracks another local branch, which is not a remote.
      if (configured && configured !== "." && names.includes(configured)) name = configured;
    }
    name ??= names.includes("origin") ? "origin" : names.length === 1 ? names[0] : undefined;
    if (!name) return undefined;
    // The configured address, not `remote get-url`, which expands `insteadOf` rewrites into an address the user never wrote.
    const configured = (await this.read(["config", "--get", `remote.${name}.url`], { allowFailure: true })).stdout.trim();
    const url = configured || (await this.remoteUrl(name));
    return url ? { name, url: redact(url) } : undefined;
  }

  /**
   * The folder's current commit and the remote's latest commit on the tracked
   * branch. The remote side is what the last fetch saw, not a live answer.
   * `pushed` says whether any of the tracked remote's branches contains the
   * current commit, which is when its page exists on the server.
   * @param trackedName The tracked remote's name when the caller already has it, to save a lookup.
   */
  async latestCommits(trackedName?: string, scope?: readonly string[]): Promise<LatestCommits> {
    const only = scopeArgs(scope);
    const line = (out: string): CommitLine | undefined => {
      const c = parseLog(out)[0];
      return c ? { ...c, shortSha: c.sha.slice(0, 7) } : undefined;
    };
    const head = await this.read(["log", "-1", `--format=${LOG_FORMAT}`, "HEAD", ...only], { allowFailure: true });
    const local = head.code === 0 ? line(head.stdout) : undefined;
    const upstream = await this.read(["log", "-1", `--format=${LOG_FORMAT}`, "@{upstream}", ...only], { allowFailure: true });
    const remote = upstream.code === 0 ? line(upstream.stdout) : undefined;
    if (!local) return { remote };
    const name = trackedName ?? (await this.trackedRemote())?.name;
    let pushed = false;
    if (name) {
      const contains = await this.read(["branch", "-r", "--contains", local.sha, "--list", `${name}/*`], { allowFailure: true });
      pushed = contains.code === 0 && contains.stdout.trim().length > 0;
    }
    return { local: { ...local, pushed }, remote };
  }

  /**
   * The folders and files this repository includes when it is a partial checkout, or
   * `undefined` for a whole one. Read from Git each time, so a repository set up by hand counts too.
   */
  async sparsePaths(): Promise<string[] | undefined> {
    const on = await this.read(["config", "--get", "core.sparseCheckout"], { allowFailure: true });
    if (on.code !== 0 || on.stdout.trim() !== "true") return undefined;
    const list = await this.read(["sparse-checkout", "list"], { allowFailure: true });
    const paths = list.code === 0 ? parseSparseList(list.stdout) : [];
    return paths.length > 0 ? paths : undefined;
  }

  /**
   * Changes which folders and files a partial checkout includes. Refuses, writing nothing,
   * when something being removed has uncommitted changes, so no work is hidden from view.
   * @param paths Folders and files to include, already cleaned.
   * @param specdevship Whether to include the SpecDevShip folders as well.
   * @returns the entries now included that were not, and the ones that no longer are.
   * @throws UserError when the repository is not a partial checkout or a removed path has changes.
   */
  async setSparsePaths(paths: readonly string[], specdevship: boolean): Promise<{ added: string[]; removed: string[] }> {
    const current = await this.sparsePaths();
    if (!current) throw new UserError("This folder is not a partial checkout.");
    const patterns = sparsePatterns(paths, specdevship);
    const next = patterns.map((p) => p.slice(1));
    const removed = current.filter((p) => !next.includes(p));
    const added = next.filter((p) => !current.includes(p));
    if (removed.length > 0) {
      const dirty = await this.read(["status", "--porcelain", "-z", "--", ...pathspecs(removed)]);
      // Each entry is "XY path"; name only the removed entries that actually hold a change.
      const changed = dirty.stdout.split(String.fromCharCode(0)).filter(Boolean).map((e) => e.slice(3));
      const named = removed.filter((r) => changed.some((c) => c === r || c.startsWith(`${r}/`)));
      if (named.length > 0) {
        throw new UserError(`${named.join(", ")} has changes that are not committed. Commit or discard them first, so nothing is hidden from view.`);
      }
    }
    await this.write(["sparse-checkout", "set", "--no-cone", ...patterns]);
    return { added, removed };
  }

  /** How many commits on local branches exist on no remote branch, as of the last fetch. */
  async unpublishedCommits(): Promise<number> {
    const r = await this.read(["rev-list", "--count", "--branches", "--not", "--remotes"], { allowFailure: true });
    return r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
  }

  /** How many stashed changes the repository holds; they would be lost if the folder were deleted. */
  async stashCount(): Promise<number> {
    const r = await this.read(["stash", "list"], { allowFailure: true });
    return r.code === 0 ? r.stdout.split("\n").filter(Boolean).length : 0;
  }

  /** Whether the named remote answers right now. Reads from the network; nothing is changed. */
  async remoteReachable(name: string, signal?: AbortSignal): Promise<boolean> {
    const r = await this.read(["ls-remote", "--exit-code", "--heads", name], { signal, allowFailure: true });
    return r.code === 0 || r.code === 2;
  }

  /** Adds a remote. The URL must not contain credentials. */
  async addRemote(name: string, url: string): Promise<void> {
    await this.write(["remote", "add", name, url]);
  }
}

/** A commit as shown in the view. */
export interface CommitLine extends CommitSummary {
  /** The first seven characters of `sha`. */
  shortSha: string;
}

/** The two commits the view shows: what this folder has, and what the remote has. */
export interface LatestCommits {
  /** The folder's current commit. */
  local?: CommitLine & { pushed: boolean };
  /** The remote's latest commit on the tracked branch, as of the last fetch. */
  remote?: CommitLine;
}

/** Outcome of a pull. */
export interface PullResult {
  outcome: "up-to-date" | "updated" | "conflict";
  /** Conflicted file paths (outcome `conflict`). */
  conflicts: string[];
  /** Number of commits brought in. */
  commits: number;
  /** Files the pull changed. */
  files: FileChange[];
}

/** A local branch. */
export interface Branch {
  name: string;
  current: boolean;
  upstream?: string;
}

/** Commits and files waiting on the remote. */
export interface Incoming {
  commits: CommitSummary[];
  files: FileChange[];
}
