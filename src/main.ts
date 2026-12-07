import { FileSystemAdapter, Menu, Notice, Plugin, TFolder, debounce, Platform } from "obsidian";
import { Core } from "./app";
import { DEFAULT_SETTINGS, normalizeSettings, type PluginSettings } from "./settings";
import { Actions, type Openers } from "./ui/actions";
import { LinkWatcher } from "./ui/links";
import { OutboundMonitor } from "./ui/outbound";
import { refreshArchiveNotes } from "./core/archiveProject";
import { FolderSwitcher } from "./ui/switcher";
import { FolderPicker } from "./ui/folderPicker";
import { GitSubfolderSettingTab } from "./ui/settingsTab";
import { statusBarText } from "./ui/statusBar";
import { GitSubfolderView, VIEW_TYPE } from "./ui/view";
import { FinishWizard, RepairModal, SetupWizard } from "./ui/wizard";

/**
 * Entry point of the Git Subfolder plugin. Builds the Git services once, then
 * registers every way into them: the ribbon, the view, commands, the folder
 * context menu and the optional status-bar item. Everything it starts is
 * registered through Obsidian so that disabling the plugin releases it.
 */
export default class GitSubfolderPlugin extends Plugin implements Openers {
  prefs: PluginSettings = { ...DEFAULT_SETTINGS };
  core!: Core;
  actions!: Actions;
  links!: LinkWatcher;
  outbound!: OutboundMonitor;
  private statusEl: HTMLElement | null = null;

  /** Called by Obsidian when the plugin is enabled. */
  override async onload(): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (!Platform.isDesktopApp || !(adapter instanceof FileSystemAdapter)) {
      new Notice("Git Subfolder works only in the desktop app.");
      return;
    }
    this.prefs = normalizeSettings(await this.loadData());
    this.core = new Core({
      vaultAbs: adapter.getBasePath(),
      configDir: this.app.vault.configDir,
      settings: this.prefs,
      save: () => this.saveData(this.prefs),
      pluginVersion: this.manifest.version,
      getSecret: (id) => this.app.secretStorage.getSecret(id),
      ogit: {
        isPluginEnabled: (id) => !!(this.app as unknown as { plugins?: { enabledPlugins?: Set<string> } }).plugins?.enabledPlugins?.has(id),
        readConfigFile: async (path) => { try { return await adapter.read(`${this.app.vault.configDir}/${path}`); } catch { return null; } },
      },
      onIncoming: (s) => new Notice(`${s.folder.path}: ${s.behind} new from the remote. Open Git Subfolder and press Sync to bring it in.`, 8000),
    });
    this.actions = new Actions(this.app, this.core, this);
    this.links = new LinkWatcher(this.app, this.core);
    this.core.store.pullHooks = this.links.hooks();
    this.core.linkCounts = () => this.links.counts();
    this.outbound = new OutboundMonitor(this.app, this.core, this.links);
    this.registerEvent(this.app.metadataCache.on("changed", (file) => this.outbound.onChanged(file)));

    this.registerView(VIEW_TYPE, (leaf) => new GitSubfolderView(leaf, this.core, this.actions, this.links, this.outbound));
    this.addSettingTab(new GitSubfolderSettingTab(this.app, this));
    this.registerRibbon();
    this.registerCommands();
    this.registerFolderMenu();
    this.registerRefresh();
    this.updateStatusBar();

    // Detection runs git, so wait until Obsidian has finished loading rather than slow its start.
    this.app.workspace.onLayoutReady(() => {
      void this.core.init().then(() => {
        this.core.store.startAutoFetch();
        this.updateStatusBar();
        // A server added since the last run may give an archived project's remote links it did not have.
        void refreshArchiveNotes(this.core).catch(() => undefined);
      });
    });
  }

  /** Called by Obsidian when the plugin is disabled; must release everything it started. */
  override onunload(): void {
    this.outbound?.dispose();
    this.core?.dispose();
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }

  // Openers ---------------------------------------------------------------

  /** Opens the view, or focuses it when it is already open. */
  async openView(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    const leaf = existing ?? this.app.workspace.getRightLeaf(false);
    if (!leaf) return;
    if (!existing) await leaf.setViewState({ type: VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  openSetup(path?: string): void { new SetupWizard(this.app, this.core, this.actions, path).open(); }

  openFinish(id: string): void {
    const folder = this.core.registry.get(id);
    if (folder) new FinishWizard(this.app, this.core, this.actions, folder).open();
  }

  openRepair(path: string, id?: string): void { new RepairModal(this.app, this.core, this.actions, path, id).open(); }

  /** Persists settings and applies the ones that take effect immediately. */
  async saveSettings(): Promise<void> {
    await this.saveData(this.prefs);
    this.core.store.startAutoFetch();
    await this.core.redetect();
    this.updateStatusBar();
    await this.core.store.refresh();
  }

  // Registration ----------------------------------------------------------

  private registerRibbon(): void {
    const ribbon = this.addRibbonIcon("git-branch", "Git Subfolder", () => void this.openView());
    ribbon.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      const menu = new Menu();
      menu.addItem((i) => i.setTitle("Sync all folders").setIcon("refresh-cw").onClick(() => void this.actions.syncAll()));
      menu.addItem((i) => i.setTitle("Check all folders for new changes").setIcon("refresh-ccw").onClick(() => void this.actions.fetchAll()));
      menu.addItem((i) => i.setTitle("Set up a folder…").setIcon("folder-plus").onClick(() => this.openSetup()));
      menu.showAtMouseEvent(ev);
    });
  }

  /** The folder commands act on, or a notice explaining there is none. */
  private active() {
    const id = this.actions.activeFolderId();
    const snap = id ? this.core.store.snapshot(id) : undefined;
    if (!snap) new Notice("Choose a folder in the Git Subfolder view first.");
    return snap;
  }

  private registerCommands(): void {
    const cmd = (id: string, name: string, run: () => void | Promise<void>): void => {
      this.addCommand({ id, name, callback: () => void run() });
    };
    cmd("open-view", "Open Git Subfolder", () => this.openView());
    cmd("add-folder", "Set up a folder…", () => this.openSetup());
    cmd("sync-active", "Sync the active folder", () => this.actions.sync(this.actions.activeFolderId()));
    cmd("sync-all", "Sync all folders", () => this.actions.syncAll());
    cmd("fetch-all", "Check all folders for new changes", () => this.actions.fetchAll());
    cmd("pull-active", "Pull the active folder", async () => { const s = this.active(); if (s) await this.actions.pull(s); });
    cmd("push-active", "Push the active folder", async () => { const s = this.active(); if (s) await this.actions.push(s); });
    cmd("commit-active", "Commit the staged changes of the active folder", async () => {
      const s = this.active();
      if (!s) return;
      if (!s.status?.staged.length) { new Notice("Nothing is staged. Stage files in the Git Subfolder view first."); return; }
      if (await this.actions.commit(s, this.actions.suggestMessage(s))) new Notice("Committed.");
    });
    cmd("refresh", "Refresh the status of all folders", () => this.core.store.refresh());
    cmd("copy-diagnostics", "Copy diagnostics", async () => { await navigator.clipboard.writeText(this.core.diagnostics()); new Notice("Diagnostics copied."); });
    cmd("restore-archived", "Restore archived project…", async () => {
      const list = this.prefs.archived;
      if (list.length === 0) { new Notice("There are no archived projects."); return; }
      new FolderPicker(this.app, list.map((a) => a.folder.path), (p) => {
        const rec = this.prefs.archived.find((a) => a.folder.path === p);
        if (rec) void this.actions.restore(rec);
      }).open();
    });
    cmd("switch-folder", "Switch folder…", async () => {
      const snaps = this.core.store.all();
      if (snaps.length === 0) { this.openSetup(); return; }
      new FolderSwitcher(this.app, snaps, (s) => { this.actions.lastSelected = s.id; void this.openView(); }).open();
    });
    cmd("choose-folder", "Select a folder to work on…", async () => {
      const all = this.core.registry.list();
      if (all.length === 0) { this.openSetup(); return; }
      new FolderPicker(this.app, all.map((f) => f.path), (p) => {
        const f = this.core.registry.list().find((x) => x.path === p);
        if (f) { this.actions.lastSelected = f.id; void this.openView(); }
      }).open();
    });
  }

  private registerFolderMenu(): void {
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof TFolder) || file.isRoot()) return;
      const managed = this.core.registry.list().find((f) => f.path === file.path);
      menu.addItem((i) => i.setSection("git-subfolder").setIcon("git-branch")
        .setTitle(managed ? "Git Subfolder: open" : "Git Subfolder: set up")
        .onClick(() => { if (managed) { this.actions.lastSelected = managed.id; void this.openView(); } else this.openSetup(file.path); }));
      if (managed) menu.addItem((i) => i.setSection("git-subfolder").setIcon("refresh-cw").setTitle("Git Subfolder: sync").onClick(() => void this.actions.sync(managed.id)));
    }));
  }

  /** Refreshes after vault changes (debounced) and on a slow timer for changes made outside Obsidian. */
  private registerRefresh(): void {
    // Only the folders that changed are read again: with many folders, re-reading all of them
    // after every edit would start a flood of Git processes.
    const changed = new Set<string>();
    const flush = debounce(() => {
      const ids = [...changed];
      changed.clear();
      if (!this.core.busy && ids.length > 0) void this.core.store.refreshSome(ids).then(() => this.updateStatusBar());
    }, 1500, true);
    const note = (path: string): void => {
      const folder = this.core.registry.containing(path);
      if (!folder) return;
      changed.add(folder.id);
      flush();
    };
    this.registerEvent(this.app.vault.on("create", (f) => note(f.path)));
    this.registerEvent(this.app.vault.on("modify", (f) => note(f.path)));
    this.registerEvent(this.app.vault.on("delete", (f) => note(f.path)));
    this.registerEvent(this.app.vault.on("rename", (f, old) => {
      // A moved folder changes the list itself, so everything is read once more.
      void this.core.registry.handleRename(old, f.path).then((moved) => { if (moved) void this.core.store.refresh().then(() => this.updateStatusBar()); });
      note(f.path);
      note(old);
    }));
    const seconds = this.prefs.refreshSeconds;
    if (seconds > 0) {
      // Each tick reads the folders read longest ago, skipping any read within the last interval.
      this.registerInterval(window.setInterval(() => {
        if (this.core.busy) return;
        const batch = Math.max(10, Math.ceil(this.core.registry.list().length / 3));
        void this.core.store.refreshStale(seconds * 500, batch).then(() => this.updateStatusBar());
      }, seconds * 1000));
    }
    this.register(this.core.store.subscribe(() => this.updateStatusBar()));
  }

  /** Shows or hides the status-bar item and refreshes its text. Click syncs the active folder. */
  updateStatusBar(): void {
    if (!this.prefs.statusBar) { this.statusEl?.remove(); this.statusEl = null; return; }
    if (!this.statusEl) {
      this.statusEl = this.addStatusBarItem();
      this.statusEl.addClass("mod-clickable");
      this.statusEl.setAttribute("role", "button");
      this.statusEl.setAttribute("aria-label", "Git Subfolder: sync the active folder");
      this.statusEl.addEventListener("click", () => void this.actions.sync(this.actions.activeFolderId()));
    }
    const id = this.actions?.activeFolderId();
    this.statusEl.setText(statusBarText(id ? this.core.store.snapshot(id) : undefined));
  }
}
