import { GitError, UserError, explain } from "../git/errors";
import { ParentGuard } from "../git/guard";
import { redact } from "../git/log";
import type { RepoQueue } from "../git/queue";
import type { GitRunner } from "../git/runner";
import type { ManagedFolder, PluginSettings } from "../settings";
import { hostOfRemote, parseRemote, type ParsedRemote } from "./remoteLinks";
import { classifyFolder, type FolderState } from "./classify";
import type { EnvState } from "./detect";
import { absFromVault, repoRel, type PathModel } from "./paths";
import type { FolderRegistry } from "./registry";
import { vaultMoves, type PathContext, type VaultMove } from "./renames";
import { listPullRequests, type PullRequestDeps, type PullRequestState } from "./prs";
import { NestedRepo, type Incoming, type LatestCommits, type RepoStatus } from "./repo";
import { SubmoduleOps, UnpushedPointerError, type PointerStatus } from "./submodule";
import { ParentScopedRepo, SubtreeOps, type PullReadiness } from "./subtree";
import { summarize, syncRepo, type SyncResult } from "./sync";

/** Everything the UI shows about one folder, refreshed together. */
export interface FolderSnapshot {
  id: string;
  folder: ManagedFolder;
  state: FolderState;
  status?: RepoStatus;
  incoming?: Incoming;
  pointer?: PointerStatus;
  subtree?: { readiness: PullReadiness; remoteMoved: boolean | "unknown"; unpushed: number | "unknown" };
  /** Commits waiting on the remote (for a subtree: 1 when the remote moved, otherwise 0). */
  behind: number;
  ahead: number;
  /** Where the folder's remote lives on the web, when the plugin knows how to link to it. */
  links?: RemoteInfo;
  /** The folder's current commit and the remote's latest, for the view. */
  latest?: LatestCommits;
  /** The folders and files a partial folder includes; absent for a whole repository. */
  sparse?: string[];
  /** For a partial folder: how many of the waiting commits touch the included paths. */
  behindIncluded?: number;
  /** A readable problem, shown instead of the data above. */
  error?: string;
  busy?: "refresh" | "fetch" | "sync";
  refreshedAt?: number;
}

/** A folder's remote: its cleaned address, and its web form when the server is known. */
export interface RemoteInfo {
  /** The remote's name (`origin`), when the folder is its own repository. */
  name?: string;
  /** The address without credentials. */
  url: string;
  /** Present only for servers the plugin knows (built in or listed in settings). */
  parsed?: ParsedRemote;
}

/** Outcome of syncing one folder as part of "sync all". */
export interface SyncOutcome {
  id: string;
  path: string;
  ok: boolean;
  result?: SyncResult;
  error?: string;
}

/** Timer functions, injectable so tests do not wait in real time. */
export interface Scheduler {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** What the store needs from the rest of the plugin. */
export interface StoreDeps {
  runner: GitRunner;
  queue: RepoQueue;
  /** Returns the current environment (re-detected when settings change). */
  getEnv: () => EnvState;
  settings: PluginSettings;
  registry: FolderRegistry;
  /** Called once per new batch of remote commits (REQ-14.0.6). */
  onIncoming?: (snapshot: FolderSnapshot) => void;
  scheduler?: Scheduler;
  lockWaitMs?: number;
  /** How to look up pull requests. Without it the pull request list is never filled in. */
  pullRequests?: PullRequestDeps;
  /** Longest random pause before each fetch of an automatic round, in milliseconds. Default 400. */
  fetchJitterMs?: number;
}

/** How a round of fetches is spread out, so a long list of folders does not hammer a server. */
export interface FetchPlan {
  /** Folders fetched at the same time. */
  parallel: number;
  /** Folders fetched at the same time from one server. */
  perHost: number;
  /** Longest random pause before each fetch, in milliseconds. */
  jitterMs: number;
}

/** Files a pull moved or removed inside a folder, as vault paths. */
export interface PullMoves {
  folderId: string;
  folderPath: string;
  moves: VaultMove[];
  removed: string[];
}

/**
 * Lets the interface look at the vault just before and just after a pull that
 * changed files, so it can find links the pull broke. Optional: without it the
 * store only records what moved.
 */
export interface PullHooks {
  before(folder: ManagedFolder): Promise<void>;
  after(folder: ManagedFolder, moves: PullMoves): Promise<void>;
}

/** What the view knows about a folder's pull requests. */
export interface PullRequestView {
  /** The last answer, if any lookup has finished. */
  state?: PullRequestState;
  /** A lookup is running now. */
  loading: boolean;
  /** When the last answer arrived (milliseconds since 1970). */
  at?: number;
}

/** The services available for a folder, depending on its mode. */
export interface FolderServices {
  repo?: NestedRepo;
  parentRepo?: ParentScopedRepo;
  submodule?: SubmoduleOps;
  subtree?: SubtreeOps;
}

/** Turns any thrown value into a sentence for the UI. */
export function describeError(e: unknown): string {
  if (e instanceof GitError) return e.message || explain(e.kind);
  if (e instanceof Error) return e.message;
  return String(e);
}

/**
 * Holds one snapshot per managed folder, refreshes them, and runs the sync
 * and fetch actions. It owns the auto-fetch timer and cancellation, and tells
 * subscribers whenever anything changes.
 */
export class FolderStore {
  private snapshots = new Map<string, FolderSnapshot>();
  private listeners = new Set<() => void>();
  private aborts = new Map<string, AbortController>();
  private notified = new Map<string, number>();
  /** When each folder was last fetched, so the longest-waiting go first. */
  private fetchedAt = new Map<string, number>();
  private roundRunning = false;
  private timer: unknown;
  /** Set by the interface; called around every pull. */
  pullHooks?: PullHooks;
  private prState = new Map<string, { state: PullRequestState; at: number }>();
  /** Pull request lookups running now, one per folder. */
  private prRuns = new Map<string, { ac: AbortController; done: Promise<void> }>();

  /** @param deps Runner, settings, registry and callbacks. */
  constructor(private readonly deps: StoreDeps) {}

  /** Registers a change listener; returns a function that removes it. */
  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /**
   * Runs an operation that may pull, and works out what it moved. The commit before
   * and after are compared read-only with Git's rename detection; nothing is written.
   * Never throws because of the tracking itself.
   */
  async trackPull<T>(folder: ManagedFolder, svc: FolderServices, run: () => Promise<T>): Promise<T> {
    const head = async (): Promise<string | undefined> => {
      try {
        return svc.repo ? await svc.repo.headSha() : svc.subtree ? await svc.subtree.headSha() : undefined;
      } catch {
        return undefined;
      }
    };
    const before = await head();
    if (before) await this.pullHooks?.before(folder).catch(() => undefined);
    try {
      return await run();
    } finally {
      const after = await head();
      if (before && after && before !== after) await this.reportMoves(folder, svc, before, after);
    }
  }

  private async reportMoves(folder: ManagedFolder, svc: FolderServices, before: string, after: string): Promise<void> {
    try {
      const changes = svc.repo ? await svc.repo.changesBetween(before, after, await svc.repo.sparsePaths()) : svc.subtree ? await svc.subtree.changesBetween(before, after) : undefined;
      if (!changes) return;
      const ctx: PathContext = { folderPath: folder.path, fromRepoRoot: !svc.repo, repoOffset: this.deps.getEnv().parent.model?.offset };
      const { moves, removed } = vaultMoves(changes, ctx);
      await this.pullHooks?.after(folder, { folderId: folder.id, folderPath: folder.path, moves, removed });
    } catch {
      // Finding moved files is a courtesy; a failure here must never turn a good pull into an error.
    }
  }

  /** What to show for a folder's pull requests. */
  pullRequestView(id: string): PullRequestView {
    const got = this.prState.get(id);
    return { state: got?.state, at: got?.at, loading: this.prRuns.has(id) };
  }

  /** Resolves when every running pull request lookup has finished. */
  async pullRequestsSettled(): Promise<void> {
    await Promise.all([...this.prRuns.values()].map((r) => r.done));
  }

  /**
   * Looks up open pull requests, for one folder or all. Does nothing unless the
   * setting is on, and runs at most one lookup per folder: asking again while
   * one runs cancels it and starts over, so an answer for an out-of-date
   * remote is never shown. Called after a sync and after each fetch, and by
   * the Refresh button; never by the periodic status refresh.
   */
  refreshPullRequests(id?: string): Promise<void> {
    const deps = this.deps.pullRequests;
    if (!this.deps.settings.showPullRequests || !deps) {
      for (const run of this.prRuns.values()) run.ac.abort();
      this.prRuns.clear();
      if (this.prState.size > 0) {
        this.prState.clear();
        this.emit();
      }
      return Promise.resolve();
    }
    const targets = this.deps.registry.list().filter((f) => !id || f.id === id);
    return Promise.all(targets.map((f) => this.lookUpPullRequests(f, deps))).then(() => undefined);
  }

  private lookUpPullRequests(folder: ManagedFolder, deps: PullRequestDeps): Promise<void> {
    this.prRuns.get(folder.id)?.ac.abort();
    const ac = new AbortController();
    const run = (async (): Promise<void> => {
      let state: PullRequestState;
      try {
        state = await listPullRequests(this.snapshots.get(folder.id)?.links?.parsed, deps, ac.signal);
      } catch (e) {
        state = { kind: "error", message: describeError(e) };
      }
      // A newer lookup replaced this one, or the plugin is shutting down: the answer is stale.
      if (ac.signal.aborted || this.prRuns.get(folder.id)?.ac !== ac) return;
      this.prState.set(folder.id, { state, at: Date.now() });
      this.prRuns.delete(folder.id);
      this.emit();
    })();
    this.prRuns.set(folder.id, { ac, done: run });
    this.emit();
    return run;
  }

  private emit(): void {
    for (const l of [...this.listeners]) l();
  }

  /** Tells subscribers something outside the snapshots changed. */
  notify(): void {
    this.emit();
  }

  /** The latest snapshot for a folder. */
  snapshot(id: string): FolderSnapshot | undefined {
    return this.snapshots.get(id);
  }

  /** Snapshots in registry order. */
  all(): FolderSnapshot[] {
    return this.deps.registry.list().map((f) => this.snapshots.get(f.id)).filter((s): s is FolderSnapshot => !!s);
  }

  /** Path model for the current environment, also when there is no parent repository. */
  private model(): PathModel {
    const env = this.deps.getEnv();
    return env.parent.model ?? { vaultAbs: env.vaultAbs, repoRoot: env.vaultAbs, offset: "" };
  }

  private guard(): ParentGuard | undefined {
    const env = this.deps.getEnv();
    if (!env.parent.model) return undefined;
    return new ParentGuard({ runner: this.deps.runner, queue: this.deps.queue, repoRoot: env.parent.model.repoRoot, lockWaitMs: this.deps.lockWaitMs });
  }

  /**
   * Builds the mode-specific services for a folder from its classified state.
   * Returns an empty object when nothing can be done yet (missing, exposed, uninitialized).
   */
  services(folder: ManagedFolder, state: FolderState): FolderServices {
    const model = this.model();
    const deps = { runner: this.deps.runner, queue: this.deps.queue, lockWaitMs: this.deps.lockWaitMs };
    const abs = absFromVault(model, folder.path);
    const guard = this.guard();
    switch (state.kind) {
      case "independent":
      case "standalone-no-parent":
        return { repo: new NestedRepo(deps, abs) };
      case "submodule": {
        if (!state.nested?.initialized || !guard) return {};
        const repo = new NestedRepo(deps, abs);
        return { repo, submodule: new SubmoduleOps(guard, repo, repoRel(model, folder.path)) };
      }
      case "subtree": {
        if (!guard) return {};
        const path = repoRel(model, folder.path);
        return {
          parentRepo: new ParentScopedRepo(guard, model.repoRoot, path),
          subtree: folder.subtree ? new SubtreeOps(guard, path, folder.subtree) : undefined,
        };
      }
      default:
        return {};
    }
  }

  /** Classifies a folder now. */
  async classify(folder: ManagedFolder): Promise<FolderState> {
    return classifyFolder({
      runner: this.deps.runner,
      env: this.deps.getEnv(),
      guard: this.guard(),
      vaultRel: folder.path,
      registeredSubtree: folder.mode === "subtree",
    });
  }

  /** Re-reads one folder, or all folders when no id is given. */
  async refresh(id?: string): Promise<void> {
    const targets = this.deps.registry.list().filter((f) => !id || f.id === id);
    await Promise.all(targets.map((f) => this.refreshOne(f)));
    // Forget snapshots of folders that left the registry.
    const live = new Set(this.deps.registry.list().map((f) => f.id));
    for (const key of [...this.snapshots.keys()]) if (!live.has(key)) this.snapshots.delete(key);
    for (const key of [...this.prState.keys()]) if (!live.has(key)) this.prState.delete(key);
    this.emit();
  }

  /**
   * Re-reads only the folders with these ids, then tells listeners once. This is what a
   * change inside one folder uses, so editing a note never re-reads every other folder.
   */
  async refreshSome(ids: Iterable<string>): Promise<void> {
    const wanted = new Set(ids);
    await Promise.all(this.deps.registry.list().filter((f) => wanted.has(f.id)).map((f) => this.refreshOne(f)));
    this.emit();
  }

  /**
   * Re-reads the folders that have gone longest without it, up to `batch` of them, skipping any
   * read within `minAgeMs`. The slow timer uses this to catch changes made outside Obsidian
   * without reading every folder each time.
   * @returns how many folders were read.
   */
  async refreshStale(minAgeMs: number, batch: number, now: number = Date.now()): Promise<number> {
    const due = this.deps.registry.list()
      .map((f) => ({ f, at: this.snapshots.get(f.id)?.refreshedAt ?? 0 }))
      .filter((x) => now - x.at >= minAgeMs)
      .sort((a, b) => a.at - b.at)
      .slice(0, Math.max(1, batch));
    if (due.length > 0) await this.refreshSome(due.map((x) => x.f.id));
    return due.length;
  }

  private async refreshOne(folder: ManagedFolder): Promise<void> {
    const previous = this.snapshots.get(folder.id);
    const snap: FolderSnapshot = { id: folder.id, folder, state: { kind: "not-applicable", reasons: [], warnings: [] }, behind: 0, ahead: 0, busy: previous?.busy };
    try {
      snap.state = await this.classify(folder);
      const svc = this.services(folder, snap.state);
      if (svc.repo) {
        snap.status = await svc.repo.status();
        snap.behind = snap.status.branch.behind;
        snap.ahead = snap.status.branch.ahead;
        snap.sparse = await svc.repo.sparsePaths();
        if (snap.behind > 0) snap.incoming = await svc.repo.incoming(undefined, snap.sparse);
        if (snap.sparse && snap.incoming) snap.behindIncluded = snap.incoming.commits.length;
        if (svc.submodule) snap.pointer = await svc.submodule.pointerStatus(true);
        await this.readRemoteInfo(snap, svc.repo, snap.sparse);
      } else if (svc.parentRepo) {
        snap.status = await svc.parentRepo.status();
        if (svc.subtree) {
          const [readiness, remoteMoved, unpushed] = await Promise.all([svc.subtree.pullReadiness(), svc.subtree.remoteHasMoved().catch(() => "unknown" as const), svc.subtree.unpushedCount()]);
          snap.subtree = { readiness, remoteMoved, unpushed };
          snap.behind = remoteMoved === true ? 1 : 0;
          snap.ahead = typeof unpushed === "number" ? unpushed : 0;
          this.readSubtreeRemote(snap, folder);
        }
      } else if (snap.state.kind === "submodule" && snap.state.nested?.initialized === false) {
        snap.error = "This submodule is not checked out yet. Use Initialize / sync.";
      }
    } catch (e) {
      snap.error = describeError(e);
    }
    snap.refreshedAt = Date.now();
    this.snapshots.set(folder.id, snap);
  }

  /**
   * Fills in the remote's web details and the two latest commits. This is only
   * decoration for the view, so a failure leaves the fields empty rather than
   * turning into an error banner.
   */
  private async readRemoteInfo(snap: FolderSnapshot, repo: NestedRepo, scope?: readonly string[]): Promise<void> {
    try {
      const tracked = await repo.trackedRemote();
      if (tracked) snap.links = { name: tracked.name, url: tracked.url, parsed: parseRemote(tracked.url, this.deps.settings) };
      snap.latest = await repo.latestCommits(tracked?.name, scope);
    } catch {
      snap.links = undefined;
      snap.latest = undefined;
    }
  }

  /** A subtree has no repository of its own: only the recorded remote and last-seen commit are known. */
  private readSubtreeRemote(snap: FolderSnapshot, folder: ManagedFolder): void {
    const rec = folder.subtree;
    if (!rec?.remote) return;
    const url = redact(rec.remote);
    snap.links = { url, parsed: parseRemote(url, this.deps.settings) };
    if (rec.lastRemoteSha) snap.latest = { remote: { sha: rec.lastRemoteSha, shortSha: rec.lastRemoteSha.slice(0, 7), author: "", time: 0, subject: "" } };
  }

  private setBusy(id: string, busy: FolderSnapshot["busy"]): void {
    const s = this.snapshots.get(id);
    if (s) s.busy = busy;
    this.emit();
  }

  /** Cancels whatever long operation is running for a folder (REQ-14.0.12). */
  cancel(id: string): void {
    this.aborts.get(id)?.abort();
  }

  /**
   * Fetches a folder (read-only) and updates its counts. For a subtree it
   * checks whether the remote has moved, since there is no local copy to fetch into.
   */
  async fetch(id: string): Promise<void> {
    const folder = this.deps.registry.get(id);
    if (!folder) return;
    const ac = new AbortController();
    this.aborts.set(id, ac);
    this.setBusy(id, "fetch");
    try {
      const state = await this.classify(folder);
      const svc = this.services(folder, state);
      if (svc.repo && (await svc.repo.remotes()).length > 0) await svc.repo.fetch(ac.signal);
    } finally {
      this.aborts.delete(id);
      this.setBusy(id, undefined);
    }
    await this.refresh(id);
    void this.refreshPullRequests(id);
  }

  /**
   * Fetches every folder, continuing past failures. The folder fetched longest ago goes first,
   * a few run at once, and no more than `perHost` hit the same server together.
   */
  async fetchAll(plan: FetchPlan = { parallel: 3, perHost: 2, jitterMs: 0 }): Promise<void> {
    const pending = this.deps.registry.list()
      .map((f) => ({ id: f.id, host: hostOfRemote(this.snapshots.get(f.id)?.links?.url ?? "") ?? `local:${f.id}` }))
      .sort((a, b) => (this.fetchedAt.get(a.id) ?? 0) - (this.fetchedAt.get(b.id) ?? 0));
    const perHost = new Map<string, number>();
    let wake: (() => void) | undefined;
    const worker = async (): Promise<void> => {
      for (;;) {
        const at = pending.findIndex((p) => (perHost.get(p.host) ?? 0) < plan.perHost);
        if (pending.length === 0) return;
        if (at < 0) {
          // Every waiting folder's server is at its limit: wait for a running fetch to finish.
          await new Promise<void>((r) => { const prev = wake; wake = () => { prev?.(); r(); }; });
          continue;
        }
        const [item] = pending.splice(at, 1);
        perHost.set(item!.host, (perHost.get(item!.host) ?? 0) + 1);
        try {
          if (plan.jitterMs > 0) await new Promise((r) => setTimeout(r, Math.random() * plan.jitterMs));
          await this.fetch(item!.id);
        } catch (e) {
          const s = this.snapshots.get(item!.id);
          if (s) s.error = describeError(e);
        } finally {
          this.fetchedAt.set(item!.id, Date.now());
          perHost.set(item!.host, (perHost.get(item!.host) ?? 1) - 1);
          const w = wake;
          wake = undefined;
          w?.();
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, plan.parallel) }, worker));
    this.emit();
  }

  /**
   * Sync one folder: fetch, pull incoming, push outgoing (REQ-14.0.1).
   * @throws on failure; the snapshot also records the message.
   */
  async sync(id: string): Promise<SyncResult> {
    const folder = this.deps.registry.get(id);
    if (!folder) throw new UserError("That folder is no longer in the list.");
    const ac = new AbortController();
    this.aborts.set(id, ac);
    this.setBusy(id, "sync");
    try {
      const state = await this.classify(folder);
      if (["exposed", "broken-gitlink", "tracked-and-nested", "missing", "not-applicable", "plain"].includes(state.kind)) {
        throw new UserError(state.warnings[0]?.message ?? "This folder is not set up for syncing yet.");
      }
      const svc = this.services(folder, state);
      let result: SyncResult;
      if (svc.subtree) {
        const ops = svc.subtree;
        result = await this.trackPull(folder, svc, () => this.syncSubtree(ops, ac.signal));
        await this.deps.registry.update(id, { subtree: svc.subtree.record });
      } else if (svc.repo) {
        const repo = svc.repo;
        result = await this.trackPull(folder, svc, () => syncRepo(repo, this.deps.settings.pullStrategy, ac.signal));
        if (svc.submodule && result.stopped !== "conflict") await this.followUpPointer(svc.submodule, result);
      } else {
        throw new UserError("This folder is not ready to sync. Check its status in the view.");
      }
      return result;
    } finally {
      this.aborts.delete(id);
      this.setBusy(id, undefined);
      await this.refresh(id);
      void this.refreshPullRequests(id);
    }
  }

  /** Subtree sync: pull, then push (a conflicted pull stops before the push). */
  private async syncSubtree(ops: SubtreeOps, signal: AbortSignal): Promise<SyncResult> {
    const pulled = await ops.pull(signal);
    if (pulled.outcome === "conflict") {
      return { pushed: 0, stopped: "conflict", summary: `Pulled with conflicts in ${pulled.conflicts.length} file(s). Nothing was pushed.` };
    }
    const unpushed = await ops.unpushedCount();
    if (unpushed === 0) return { pushed: 0, summary: pulled.outcome === "updated" ? "Pulled the latest. Nothing to push." : "Already up to date." };
    await ops.push(signal);
    return { pushed: typeof unpushed === "number" ? unpushed : 1, summary: pulled.outcome === "updated" ? "Pulled and pushed." : summarize(undefined, typeof unpushed === "number" ? unpushed : 1, false) };
  }

  /** After a submodule sync, update the vault pointer automatically when the user asked for that. */
  private async followUpPointer(ops: SubmoduleOps, result: SyncResult): Promise<void> {
    if (!this.deps.settings.autoUpdatePointer) return;
    try {
      await ops.updateParentPointer();
      result.summary += " Updated the vault pointer.";
    } catch (e) {
      if (!(e instanceof UnpushedPointerError)) throw e;
    }
  }

  /** Syncs every folder in turn and reports each result (REQ-14.0.11). */
  async syncAll(): Promise<SyncOutcome[]> {
    const outcomes: SyncOutcome[] = [];
    for (const f of this.deps.registry.list()) {
      try {
        outcomes.push({ id: f.id, path: f.path, ok: true, result: await this.sync(f.id) });
      } catch (e) {
        outcomes.push({ id: f.id, path: f.path, ok: false, error: describeError(e) });
      }
    }
    return outcomes;
  }

  /**
   * One auto-fetch round: fetch everything read-only, tell the UI about new
   * remote commits once per change, and optionally pull when that is safe
   * (REQ-14.0.5, 14.0.6, 14.0.9).
   */
  async autoFetchTick(): Promise<void> {
    // A round that takes longer than the interval must not be started again on top of itself.
    if (this.roundRunning) return;
    this.roundRunning = true;
    try {
      await this.fetchAll({ parallel: 3, perHost: 2, jitterMs: this.deps.fetchJitterMs ?? 400 });
    } finally {
      this.roundRunning = false;
    }
    for (const snap of this.all()) {
      const last = this.notified.get(snap.id) ?? 0;
      if (snap.behind > last) {
        this.notified.set(snap.id, snap.behind);
        if (this.deps.settings.notifyOnIncoming) this.deps.onIncoming?.(snap);
      } else if (snap.behind === 0) {
        this.notified.delete(snap.id);
      }
      if (this.deps.settings.autoPullWhenSafe && this.isSafeToAutoPull(snap)) {
        try {
          const svc = this.services(snap.folder, snap.state);
          if (svc.repo) {
            const repo = svc.repo;
            await this.trackPull(snap.folder, svc, () => repo.pull("ff-only"));
            await this.refresh(snap.id);
          }
        } catch {
          // A failed opportunistic pull is not worth interrupting the user; the counts stay visible.
        }
      }
    }
  }

  /** Clean working tree, behind but not ahead, nothing mid-merge: a fast-forward is all that can happen. */
  private isSafeToAutoPull(s: FolderSnapshot): boolean {
    const st = s.status;
    if (!st || s.error || s.behind === 0 || s.ahead > 0) return false;
    if (!["independent", "submodule", "standalone-no-parent"].includes(s.state.kind)) return false;
    return st.staged.length + st.unstaged.length + st.untracked.length + st.conflicts.length === 0;
  }

  /** Starts the periodic auto-fetch using the configured interval (0 turns it off). */
  startAutoFetch(): void {
    this.stopAutoFetch();
    const minutes = this.deps.settings.autoFetchMinutes;
    if (!(minutes > 0)) return;
    const sched = this.deps.scheduler ?? { setInterval: (f, ms) => setInterval(f, ms), clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>) };
    this.timer = sched.setInterval(() => void this.autoFetchTick(), minutes * 60_000);
  }

  /** Stops the timer and cancels running operations (called on unload). */
  stopAutoFetch(): void {
    if (this.timer !== undefined) {
      const sched = this.deps.scheduler ?? { clearInterval: (h: unknown) => clearInterval(h as ReturnType<typeof setInterval>) };
      sched.clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** Releases timers and aborts anything running. */
  dispose(): void {
    this.stopAutoFetch();
    for (const ac of this.aborts.values()) ac.abort();
    for (const run of this.prRuns.values()) run.ac.abort();
    this.prRuns.clear();
    this.listeners.clear();
  }
}
