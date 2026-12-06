import { UserError } from "../git/errors";
import type { ParentGuard } from "../git/guard";
import { parseGitmodules, parseLsFilesStage } from "../git/parse";
import type { NestedRepo, PullResult } from "./repo";

/** How a submodule's checked-out commit relates to what the vault repository records. */
export interface PointerStatus {
  /** The submodule's checked-out commit, if it is initialized. */
  head?: string;
  /** The commit recorded in the vault repository's last commit, if any. */
  committed?: string;
  /** The commit recorded in the vault repository's index (staged), if any. */
  staged?: string;
  initialized: boolean;
  /** HEAD is detached rather than on a branch. */
  detached: boolean;
  /** The checked-out commit differs from what the vault repository last committed. */
  pointerOutOfDate: boolean;
  /** A pointer change is already staged in the vault repository. */
  pointerStaged: boolean;
  /** The checked-out commit is not on any remote branch yet. */
  unpushed: boolean;
}

/**
 * Raised when the parent would record a commit that exists only on this
 * machine: anyone restoring the vault elsewhere could not fetch it (REQ-5.0.5).
 */
export class UnpushedPointerError extends UserError {
  constructor() {
    super("The submodule's latest commit has not been pushed. If you record it in your vault now, a restored copy will not be able to fetch it. Push the submodule first.");
    this.name = "UnpushedPointerError";
  }
}

/** Operations specific to a submodule folder. */
export class SubmoduleOps {
  /**
   * @param guard Parent-repository guard (all parent access goes through it).
   * @param repo The submodule's own repository.
   * @param folder Repo-relative path of the submodule in the vault repository.
   */
  constructor(
    private readonly guard: ParentGuard,
    private readonly repo: NestedRepo,
    private readonly folder: string,
  ) {}

  /** Pointer state per REQ-5.0.1. */
  async pointerStatus(initialized: boolean): Promise<PointerStatus> {
    const staged = parseLsFilesStage((await this.guard.readQuery(["ls-files", "--stage", "-z", "--", this.folder])).stdout).find(
      (e) => e.mode === "160000" && e.path === this.folder,
    )?.sha;
    const treeLine = (await this.guard.readQuery(["ls-tree", "HEAD", "--", this.folder], { allowFailure: true })).stdout.trim();
    const committed = /^160000 commit ([0-9a-f]+)\t/.exec(treeLine)?.[1];
    if (!initialized) {
      return { initialized, detached: false, committed, staged, pointerOutOfDate: false, pointerStaged: staged !== committed, unpushed: false };
    }
    const head = await this.repo.headSha();
    const status = await this.repo.status();
    return {
      initialized,
      head,
      committed,
      staged,
      detached: status.branch.detached,
      pointerOutOfDate: head !== committed,
      pointerStaged: staged !== committed,
      unpushed: head ? !(await this.repo.isOnRemote(head)) : false,
    };
  }

  /**
   * Stages the new pointer, and optionally commits it, touching only the
   * submodule's path (REQ-5.0.2). Refuses to record an unpushed commit unless told to.
   * @param options.message When set, also commits the pointer in the vault repository.
   * @param options.allowUnpushed Record the pointer even though the commit is only local.
   */
  async updateParentPointer(options: { message?: string; allowUnpushed?: boolean } = {}): Promise<void> {
    const head = await this.repo.headSha();
    if (head && !options.allowUnpushed && !(await this.repo.isOnRemote(head))) throw new UnpushedPointerError();
    await this.guard.stagePaths(this.folder, [this.folder]);
    if (options.message) await this.guard.commitPaths(this.folder, options.message, [this.folder]);
  }

  /**
   * Fetches and fast-forwards the submodule to its tracked branch. The vault
   * pointer then needs updating; this does not do that by itself (REQ-5.0.3).
   */
  async updateFromRemote(signal?: AbortSignal): Promise<PullResult> {
    await this.repo.fetch(signal);
    return this.repo.pull("ff-only", signal);
  }

  /** `submodule sync` then `submodule update --init`, for this path only (REQ-5.0.4). */
  async initSync(signal?: AbortSignal): Promise<void> {
    const scope = { folder: this.folder };
    await this.guard.scopedWrite(["submodule", "sync", "--", this.folder], { scope, signal });
    await this.guard.scopedWrite(["submodule", "update", "--init", "--", this.folder], { scope, signal, timeoutMs: null });
  }

  /**
   * The branch this submodule follows: the `.gitmodules` branch, else the
   * remote's default, else `main` or `master` if present.
   */
  async trackedBranch(): Promise<string | undefined> {
    const modules = parseGitmodules(
      (await this.guard.readQuery(["config", "-f", ".gitmodules", "--null", "--get-regexp", "^submodule\\."], { allowFailure: true })).stdout,
    );
    const declared = modules.find((m) => m.path === this.folder)?.branch;
    if (declared) return declared;
    const def = await this.repo.originDefaultBranch();
    if (def) return def;
    for (const name of ["main", "master"]) {
      if (await this.repo.refExists(`refs/remotes/origin/${name}`)) return name;
    }
    return undefined;
  }

  /** Leaves a detached HEAD by checking out the tracked branch (REQ-5.0.6). */
  async checkoutTrackedBranch(): Promise<string> {
    const branch = await this.trackedBranch();
    if (!branch) throw new UserError("Could not work out which branch this submodule follows. Switch to a branch manually.");
    await this.repo.checkoutTracking(branch);
    return branch;
  }
}
