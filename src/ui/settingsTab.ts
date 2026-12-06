import { Notice, PluginSettingTab, Setting, type App } from "obsidian";
import type GitSubfolderPlugin from "../main";

/**
 * Every setting from the requirements. Each change is saved immediately and
 * takes effect without a restart (REQ-11.0.1).
 */
export class GitSubfolderSettingTab extends PluginSettingTab {
  /** @param plugin Owning plugin. */
  constructor(app: App, private readonly plugin: GitSubfolderPlugin) {
    super(app, plugin);
  }

  override display(): void {
    const { containerEl: el } = this;
    el.empty();
    const s = this.plugin.prefs;
    const save = (): Promise<void> => this.plugin.saveSettings();

    new Setting(el).setName("Git").setHeading();
    new Setting(el).setName("Git executable").setDesc("Leave empty to find Git automatically. Set a full path if Git is installed somewhere unusual.")
      .addText((t) => t.setPlaceholder("git").setValue(s.gitPath).onChange(async (v) => { s.gitPath = v.trim(); await save(); }));
    const env = this.plugin.core.env;
    new Setting(el).setName("Detected").setDesc(env?.git.ok ? `Git ${env.git.version ?? ""}${env.subtree ? ", with subtree support" : ", without subtree support"}.` : "Git was not found.");

    new Setting(el).setName("Syncing").setHeading();
    new Setting(el).setName("Check for new changes every").setDesc("Minutes between read-only checks of each remote. Nothing in your files changes. 0 turns it off.")
      .addText((t) => t.setValue(String(s.autoFetchMinutes)).onChange(async (v) => { const n = Number(v); if (Number.isFinite(n) && n >= 0) { s.autoFetchMinutes = n; await save(); } }));
    new Setting(el).setName("Notify when the remote has new commits").addToggle((t) => t.setValue(s.notifyOnIncoming).onChange(async (v) => { s.notifyOnIncoming = v; await save(); }));
    new Setting(el).setName("Pull automatically when it is safe").setDesc("Only for folders with no uncommitted changes where the pull can fast-forward. Off by default.")
      .addToggle((t) => t.setValue(s.autoPullWhenSafe).onChange(async (v) => { s.autoPullWhenSafe = v; await save(); }));
    new Setting(el).setName("Update the submodule pointer after syncing").setDesc("Records the new commit in the vault repository for that folder only. Off by default; your backup tool will usually do this for you.")
      .addToggle((t) => t.setValue(s.autoUpdatePointer).onChange(async (v) => { s.autoUpdatePointer = v; await save(); }));
    new Setting(el).setName("When pulling").setDesc("Rebase is deliberately not offered.")
      .addDropdown((d) => d.addOptions({ merge: "Merge", "ff-only": "Fast-forward only" }).setValue(s.pullStrategy).onChange(async (v) => { s.pullStrategy = v as typeof s.pullStrategy; await save(); }));

    new Setting(el).setName("Working in a folder").setHeading();
    new Setting(el).setName("Commit message template").setDesc("Placeholders: {{folder}}, {{count}}, {{date}}.")
      .addText((t) => t.setValue(s.commitTemplate).onChange(async (v) => { s.commitTemplate = v; await save(); }));
    new Setting(el).setName("Confirm before discarding changes").addToggle((t) => t.setValue(s.confirmRisky).onChange(async (v) => { s.confirmRisky = v; await save(); }));
    new Setting(el).setName("Refresh status every").setDesc("Seconds. Changes in the vault refresh immediately; this catches changes made outside Obsidian. Takes effect after restarting Obsidian.")
      .addText((t) => t.setValue(String(s.refreshSeconds)).onChange(async (v) => { const n = Number(v); if (Number.isFinite(n) && n >= 0) { s.refreshSeconds = n; await save(); } }));
    new Setting(el).setName("Show a status-bar item").setDesc("Shows the active folder’s state. Click it to sync.")
      .addToggle((t) => t.setValue(s.statusBar).onChange(async (v) => { s.statusBar = v; await save(); }));

    new Setting(el).setName("Safety").setHeading();
    new Setting(el).setName("Backup folder").setDesc("Where copies are saved before anything is deleted. Must be outside your vault. Empty uses a folder in your home directory.")
      .addText((t) => t.setPlaceholder("Default").setValue(s.backupDir).onChange(async (v) => { s.backupDir = v.trim(); await save(); }));

    new Setting(el).setName("Support").setHeading();
    new Setting(el).setName("Copy diagnostics").setDesc("Versions, modes and vault-relative paths. No absolute paths or credentials.")
      .addButton((b) => b.setButtonText("Copy").onClick(async () => { await navigator.clipboard.writeText(this.plugin.core.diagnostics()); new Notice("Diagnostics copied."); }));
  }
}
