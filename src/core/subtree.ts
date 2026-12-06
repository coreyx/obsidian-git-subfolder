import { rm } from "node:fs/promises";
import { parseRenameStatus, type ChangeSet } from "./renames";
import { resolve, sep } from "node:path";
import { GitError, UserError, classifyStderr, explain } from "../git/errors";
import type { ParentGuard } from "../git/guard";
import { parseNameStatus, parseStatusV2, type StatusChange } from "../git/parse";
import type { SubtreeRecord } from "../settings";
import { groupStatus, type CommitResult, type RepoStatus } from "./repo";

/** Why a subtree pull cannot run right now. */
export interface PullReadiness {
  ok: boolean;
  /** Modified tracked files under the subtree folder. */
  underFolder: string[];
  /** Modified tracked files elsewhere in the vault repository. */
  outside: string[];
}

/** Outcome of a subtree pull. */
export interface SubtreePullResult {
  outcome: "up-to-date" | "updated" | "conflict";
  conflicts: string[];
}

/**
 * Subtree-specific operations. `git subtree pull` insists on a completely
 * clean working tree, so the plugin checks first and explains rather than
 * stashing or committing the user's other files (design D5).
 */
export class SubtreeOps {
  /**
   * @param guard Vault-repository guard.
   * @param folder Repo-relative path of the subtree.
   * @param record Stored remote, branch and squash flag.
   */
  constructor(
    private readonly guard: ParentGuard,
    private readonly folder: string,
    readonly record: SubtreeRecord,
  ) {}

  /** The vault repository's HEAD, which a subtree pull moves forward. */
  async headSha(): Promise<string | undefined> {
    const r = await this.guard.readQuery(["rev-parse", "--verify", "-q", "HEAD"], { allowFailure: true });
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  /** What moved inside this subtree between two vault commits, read-only. Paths start at the vault repository's root. */
  async changesBetween(before: string, after: string): Promise<ChangeSet> {
    const r = await this.guard.readQuery(["diff", "-M", "--name-status", "-z", before, after, "--", this.folder], { allowFailure: true });
    return r.code === 0 ? parseRenameStatus(r.stdout) : { renames: [], deleted: [], added: [], modified: [] };
  }

  /** Lists modified tracked files in the whole vault repository, split by location. */
  async pullReadiness(): Promise<PullReadiness> {
    const out = (await this.guard.readQuery(["status", "--porcelain=v2", "-z", "--untracked-files=no"])).stdout;
    const dirty = parseStatusV2(out).changes.map((c) => c.path);
    const prefix = this.folder + "/";
    const underFolder = dirty.filter((p) => p === this.folder || p.startsWith(prefix));
    const outside = dirty.filter((p) => !(p === this.folder || p.startsWith(prefix)));
    return { ok: dirty.length === 0, underFolder, outside };
  }

  /**
   * Pulls the remote branch into the folder (REQ-6.0.2).
   * @throws UserError listing why when the vault repository is not clean.
   */
  async pull(signal?: AbortSignal): Promise<SubtreePullResult> {
    const ready = await this.pullReadiness();
    if (!ready.ok) {
      const shown = [...ready.underFolder, ...ready.outside].slice(0, 5).join(", ");
      throw new UserError(
        `Git only pulls a subtree into a clean vault repository, and these files have uncommitted changes: ${shown}${ready.underFolder.length + ready.outside.length > 5 ? ", …" : ""}. Commit them first, for example with a backup, then try again.`,
      );
    }
    const before = (await this.guard.readQuery(["rev-parse", "HEAD"])).stdout.trim();
    const args = [
      "subtree", "pull", `--prefix=${this.folder}`, this.record.remote, this.record.branch,
      ...(this.record.squash ? ["--squash"] : []),
      "-m", `Merge subtree ${this.folder} from ${this.record.branch}`,
    ];
    try {
      await this.guard.scopedWrite(args, { scope: { folder: this.folder }, signal, timeoutMs: null });
    } catch (e) {
      if (e instanceof GitError && e.kind === "MergeConflict") {
        const status = parseStatusV2((await this.guard.readQuery(["status", "--porcelain=v2", "-z", "--untracked-files=no"])).stdout);
        return { outcome: "conflict", conflicts: status.changes.filter((c) => c.kind === "unmerged").map((c) => c.path) };
      }
      throw e;
    }
    const after = (await this.guard.readQuery(["rev-parse", "HEAD"])).stdout.trim();
    await this.markRemote();
    return { outcome: before === after ? "up-to-date" : "updated", conflicts: [] };
  }

  /**
   * Pushes the folder's history to the remote branch (REQ-6.0.3). A rejection
   * means the remote has newer commits and the user must pull first.
   */
  async push(signal?: AbortSignal): Promise<void> {
    await this.guard.scopedWrite(
      ["subtree", "push", `--prefix=${this.folder}`, this.record.remote, this.record.branch],
      { scope: { folder: this.folder }, signal, timeoutMs: null },
    );
    this.record.lastPushedHead = (await this.guard.readQuery(["rev-parse", "HEAD"])).stdout.trim();
    await this.markRemote();
  }

  /** Abandons a conflicted subtree pull. */
  async abort(): Promise<void> {
    await this.guard.abortMerge(this.folder);
  }

  /**
   * Parent commits that touched the folder since it was last pushed, or
   * `"unknown"` when no push has been recorded (REQ-6.0.6). Cheap: one `rev-list`.
   */
  async unpushedCount(): Promise<number | "unknown"> {
    const since = this.record.lastPushedHead;
    if (!since) return "unknown";
    const r = await this.guard.readQuery(["rev-list", "--count", `${since}..HEAD`, "--", this.folder], { allowFailure: true });
    return r.code === 0 ? Number(r.stdout.trim()) || 0 : "unknown";
  }

  /** The remote branch's current commit, via a read-only `ls-remote`. */
  async remoteSha(signal?: AbortSignal): Promise<string | undefined> {
    const r = await this.guard.readQuery(["ls-remote", this.record.remote, `refs/heads/${this.record.branch}`], { signal, allowFailure: true });
    return r.code === 0 ? r.stdout.split(/\s/)[0] || undefined : undefined;
  }

  /** True/false when the remote has moved since our last pull or push; `unknown` if never recorded. */
  async remoteHasMoved(signal?: AbortSignal): Promise<boolean | "unknown"> {
    const now = await this.remoteSha(signal);
    if (!now || !this.record.lastRemoteSha) return "unknown";
    return now !== this.record.lastRemoteSha;
  }

  /** Remembers the remote's commit after we synchronised with it. */
  private async markRemote(): Promise<void> {
    const sha = await this.remoteSha();
    if (sha) this.record.lastRemoteSha = sha;
  }
}

/**
 * Status, staging, commit and diff for a subtree folder. The files live in the
 * vault repository, so every command runs there, path-scoped through the guard.
 * Paths here are repo-relative (as Git reports them for the vault repository).
 */
export class ParentScopedRepo {
  /**
   * @param guard Vault-repository guard.
   * @param repoRoot Absolute repository root (needed to delete untracked files).
   * @param folder Repo-relative folder path.
   */
  constructor(
    private readonly guard: ParentGuard,
    private readonly repoRoot: string,
    private readonly folder: string,
  ) {}

  /** Status of this folder only. */
  async status(): Promise<RepoStatus> {
    const parsed = parseStatusV2(await this.guard.status(this.folder));
    return { branch: parsed.branch, hasCommits: parsed.branch.oid !== undefined, ...groupStatus(parsed.changes) };
  }

  /** Stages files (repo-relative, inside the folder). */
  async stage(files: readonly string[]): Promise<void> {
    await this.guard.stagePaths(this.folder, files);
  }

  /** Unstages files. */
  async unstage(files: readonly string[]): Promise<void> {
    await this.guard.unstagePaths(this.folder, files);
  }

  /** Stages everything under the folder (never anything else). */
  async stageAll(): Promise<void> {
    await this.guard.stagePaths(this.folder, [this.folder]);
  }

  /** Discards changes: tracked files are restored from HEAD, untracked files deleted. */
  async discard(changes: readonly StatusChange[]): Promise<void> {
    const tracked = changes.filter((c) => c.kind !== "untracked").map((c) => c.path);
    if (tracked.length > 0) await this.guard.restorePaths(this.folder, tracked);
    for (const c of changes.filter((x) => x.kind === "untracked")) {
      const target = resolve(this.repoRoot, c.path);
      if (!target.startsWith(resolve(this.repoRoot, this.folder) + sep)) throw new UserError("Refusing to delete a path outside the folder.");
      await rm(target, { recursive: true, force: true });
    }
  }

  /** Unified diff of one file. */
  async diff(file: string, options: { staged?: boolean; untracked?: boolean } = {}): Promise<string> {
    if (options.untracked) {
      const r = await this.guard.readQuery(["diff", "--no-index", "--no-color", "--", "/dev/null", file], { allowFailure: true });
      return r.stdout;
    }
    return (await this.guard.readQuery(["diff", "--no-color", ...(options.staged ? ["--cached"] : []), "--", file])).stdout;
  }

  /** Whether Git has an identity to commit with. */
  async hasIdentity(): Promise<boolean> {
    return (await this.guard.readQuery(["var", "GIT_COMMITTER_IDENT"], { allowFailure: true })).code === 0;
  }

  /**
   * Commits only the files staged under this folder, so anything else staged
   * in the vault repository stays staged and out of the commit (design D3).
   */
  async commit(message: string): Promise<CommitResult> {
    if (message.trim() === "") throw new UserError("Enter a commit message.");
    if (!(await this.hasIdentity())) throw new GitError("NoIdentity", explain("NoIdentity"));
    const staged = (await this.status()).staged.map((c) => c.path);
    if (staged.length === 0) throw new GitError("NothingToCommit", "Nothing is staged to commit.");
    await this.guard.commitPaths(this.folder, message, staged);
    return { sha: (await this.guard.readQuery(["rev-parse", "HEAD"])).stdout.trim() };
  }

  /** Files changed by the last pull, for "open the files that changed". */
  async changedBetween(from: string, to: string): Promise<string[]> {
    const out = (await this.guard.readQuery(["diff", "--name-status", "-z", from, to, "--", this.folder])).stdout;
    return parseNameStatus(out).map((c) => c.path);
  }
}

/** Re-exported so callers can classify raw failures consistently. */
export { classifyStderr };
