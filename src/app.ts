import { homedir } from "node:os";
import { resolve } from "node:path";
import { defaultArchiveRoot } from "./core/archive";
import { detectEnvironment, type EnvState } from "./core/detect";
import { buildDiagnostics } from "./core/diagnostics";
import { ogitNotices, probeObsidianGit, type OgitHost, type OgitNotice, type OgitProbe } from "./core/ogit";
import { executePlan, type ExecuteHooks, type Plan, type PlanContext, type PlanReport } from "./core/plan";
import { httpsGet } from "./core/http";
import { normalizeHostName, validateHostEntry } from "./core/hosts";
import { FolderRegistry, discoverSubmodules } from "./core/registry";
import { FolderStore, type FolderSnapshot, type StoreDeps } from "./core/store";
import { ParentGuard } from "./git/guard";
import { CommandLog } from "./git/log";
import { RepoQueue } from "./git/queue";
import { GitRunner } from "./git/runner";
import type { HostKind, PluginSettings } from "./settings";

/** What the core needs from the Obsidian plugin object. */
export interface CoreHost {
  /** Absolute vault folder. */
  vaultAbs: string;
  /** The vault's config folder name, usually `.obsidian`. */
  configDir: string;
  settings: PluginSettings;
  save(): Promise<void>;
  ogit: OgitHost;
  pluginVersion: string;
  /** Reads a secret by name from Obsidian's secret storage; absent in tests. */
  getSecret?(id: string): string | null;
  /** Shows a short message and returns when it is dismissed. */
  onIncoming(snapshot: FolderSnapshot): void;
}

/**
 * Everything below the user interface: the runner, the folder list, the
 * store, environment detection and plan execution. Kept free of Obsidian
 * imports so the whole thing runs in tests against real repositories.
 */
export class Core {
  readonly log = new CommandLog();
  readonly queue = new RepoQueue();
  readonly runner: GitRunner;
  readonly registry: FolderRegistry;
  readonly store: FolderStore;
  env!: EnvState;
  ogit: OgitProbe = { enabled: false };
  /** Submodules registered in the vault repository but not yet listed in the plugin. */
  discovered: string[] = [];
  /** Set by the interface: counts from the last link check. */
  linkCounts?: () => { broken: number; retargeted: number; removed: number; canvases: number };
  private running = false;

  /** @param host Vault location, settings and callbacks. */
  constructor(readonly host: CoreHost, storeOverrides: Partial<StoreDeps> = {}) {
    this.runner = new GitRunner({ gitPath: host.settings.gitPath || "git", log: this.log, maxParallel: host.settings.parallelGit });
    this.registry = new FolderRegistry(host.settings, () => host.save(), host.configDir);
    this.store = new FolderStore({
      runner: this.runner, queue: this.queue, getEnv: () => this.env, settings: host.settings, registry: this.registry,
      onIncoming: (s) => host.onIncoming(s),
      pullRequests: {
        runTool: (exe, args, options) => this.runner.runTool(exe, args, options),
        httpGet: (url, options) => httpsGet(url, options),
        getSecret: (id) => host.getSecret?.(id) ?? null,
        settings: host.settings,
      },
      ...storeOverrides,
    });
  }

  /**
   * Adds a server to the user's list so its remotes get links.
   * @returns a sentence explaining why it was not added, or `undefined` when it was.
   */
  async addHost(host: string, kind: HostKind): Promise<string | undefined> {
    const problem = validateHostEntry({ host }, this.host.settings.customHosts);
    if (problem) return problem;
    this.host.settings.customHosts.push({ host: normalizeHostName(host)!, kind });
    await this.host.save();
    await this.store.refresh();
    return undefined;
  }

  /** Looks up pull requests now (the Refresh button, and when the setting is switched on). */
  refreshPullRequests(id?: string): Promise<void> {
    return this.store.refreshPullRequests(id);
  }

  /** Detects Git and the vault repository, then reads every folder. Safe to call again. */
  async init(): Promise<void> {
    await this.redetect();
    await this.store.refresh();
    await this.rediscover();
    void this.store.refreshPullRequests();
  }

  /** Looks for submodules the user already has, so they can be added with one click (REQ-2.0.3). */
  async rediscover(): Promise<void> {
    const model = this.env.parent.model;
    this.discovered = model
      ? await discoverSubmodules(new ParentGuard({ runner: this.runner, queue: this.queue, repoRoot: model.repoRoot }), model, this.registry.list()).catch(() => [])
      : [];
    this.store.notify();
  }

  /** Lists every discovered submodule in the plugin. Runs no Git command that changes anything. */
  async adoptDiscovered(): Promise<number> {
    const paths = [...this.discovered];
    for (const p of paths) await this.registry.add(p, "submodule");
    await this.store.refresh();
    await this.rediscover();
    return paths.length;
  }

  /** Re-reads the environment (after settings change, or after a plan created a repository). */
  async redetect(): Promise<void> {
    this.runner.setGitPath(this.host.settings.gitPath || "git");
    this.runner.setMaxParallel(this.host.settings.parallelGit);
    this.env = await detectEnvironment({ runner: this.runner, vaultAbs: this.host.vaultAbs, configuredGitPath: this.host.settings.gitPath });
    this.ogit = await probeObsidianGit(this.host.ogit);
  }

  /** Guidance about obsidian-git for the banner area. */
  notices(): OgitNotice[] {
    return ogitNotices(this.ogit, {
      kinds: this.store.all().map((s) => s.state.kind),
      vaultAbs: this.host.vaultAbs,
      repoRoot: this.env.parent.model?.repoRoot,
    });
  }

  /** Where archives are written: the setting, or a folder outside the vault. */
  archiveRoot(): string {
    return this.host.settings.backupDir ? resolve(this.host.settings.backupDir) : defaultArchiveRoot(this.host.vaultAbs);
  }

  /** Builds the context a plan runs with. */
  planContext(signal?: AbortSignal): PlanContext {
    const model = this.env.parent.model ?? { vaultAbs: this.host.vaultAbs, repoRoot: this.host.vaultAbs, offset: "" };
    return {
      runner: this.runner, queue: this.queue, env: this.env, model, settings: this.host.settings, registry: this.registry,
      guard: this.env.parent.model ? new ParentGuard({ runner: this.runner, queue: this.queue, repoRoot: model.repoRoot }) : undefined,
      archiveRoot: this.archiveRoot(), archived: new Set(), archives: [], signal,
    };
  }

  /** True while a setup or teardown is running; the UI disables other actions. */
  get busy(): boolean {
    return this.running;
  }

  /** Runs a plan, then re-detects the environment and refreshes every folder. */
  async runPlan(plan: Plan, ctx: PlanContext, hooks: ExecuteHooks): Promise<PlanReport> {
    this.running = true;
    try {
      return await executePlan(plan, ctx, hooks);
    } finally {
      this.running = false;
      await this.redetect();
      await this.store.refresh();
      await this.rediscover();
    }
  }

  /** Text for "Copy diagnostics". */
  diagnostics(): string {
    return buildDiagnostics({
      pluginVersion: this.host.pluginVersion, env: this.env, ogit: this.ogit, settings: this.host.settings,
      snapshots: this.store.all(), homePath: homedir(), secretIsSet: (id) => !!this.host.getSecret?.(id), linkCounts: this.linkCounts?.(),
    });
  }

  /** Stops timers and cancels running operations. */
  dispose(): void {
    this.store.dispose();
  }
}
