import { Notice, PluginSettingTab, SecretComponent, Setting, type App } from "obsidian";
import { refreshArchiveNotes } from "../core/archiveProject";
import { normalizeHostName, normalizeWebUrl, validateHostEntry } from "../core/hosts";
import type { HostKind } from "../settings";
import type GitSubfolderPlugin from "../main";

/** Names shown for each kind of server. */
const KIND_NAMES: Record<HostKind, string> = { github: "GitHub", gitlab: "GitLab", bitbucket: "Bitbucket", forgejo: "Forgejo" };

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

    new Setting(el).setName("Parallel Git commands").setDesc("Most Git commands running at once across all folders, from 1 to 16. Lower it if Obsidian slows down with many folders. Applies the next time folders are read.")
      .addText((t) => t.setValue(String(s.parallelGit)).onChange(async (v) => { const n = Number(v); if (Number.isInteger(n) && n >= 1 && n <= 16) { s.parallelGit = n; this.plugin.core.runner.setMaxParallel(n); await save(); } }));

    new Setting(el).setName("Working in a folder").setHeading();
    new Setting(el).setName("Commit message template").setDesc("Placeholders: {{folder}}, {{count}}, {{date}}.")
      .addText((t) => t.setValue(s.commitTemplate).onChange(async (v) => { s.commitTemplate = v; await save(); }));
    new Setting(el).setName("Confirm before discarding changes").addToggle((t) => t.setValue(s.confirmRisky).onChange(async (v) => { s.confirmRisky = v; await save(); }));
    new Setting(el).setName("Refresh status every").setDesc("Seconds. Changes in the vault refresh immediately; this catches changes made outside Obsidian. Takes effect after restarting Obsidian.")
      .addText((t) => t.setValue(String(s.refreshSeconds)).onChange(async (v) => { const n = Number(v); if (Number.isFinite(n) && n >= 0) { s.refreshSeconds = n; await save(); } }));
    new Setting(el).setName("Terminal program").setDesc("Opened in a folder by Open in terminal. Leave empty to use Windows Terminal or PowerShell on Windows, Terminal on macOS, or the first terminal found on Linux. A program you set is started with the folder as its working directory and nothing else.")
      .addText((t) => t.setPlaceholder("Automatic").setValue(s.terminalPath).onChange(async (v) => { s.terminalPath = v.trim(); await save(); }));
    new Setting(el).setName("Check links after a pull moves files").setDesc("Read-only. When a pull moves or renames files, lists notes whose links stopped working or now point at a different note. Obsidian does not update links for files moved outside it.")
      .addToggle((t) => t.setValue(s.checkLinksAfterPull).onChange(async (v) => { s.checkLinksAfterPull = v; await save(); }));
    new Setting(el).setName("Fix links in the folder too").setDesc("Links inside the managed folder are the remote's own files. Fixing them leaves uncommitted changes you can commit and push. Off by default: only notes outside the folder are fixed.")
      .addToggle((t) => t.setValue(s.fixLinksInFolder).onChange(async (v) => { s.fixLinksInFolder = v; await save(); }));
    new Setting(el).setName("Fix links automatically after a pull").setDesc("Only when Obsidian's “Automatically update internal links” is on. Off by default; otherwise you get a preview first.")
      .addToggle((t) => t.setValue(s.fixLinksAutomatically).onChange(async (v) => { s.fixLinksAutomatically = v; await save(); }));
    new Setting(el).setName("Warn about links that leave a managed folder").setDesc("When a note inside a managed folder links to a file outside it, show a notice and list it in the view. Others who get the repository will not have that file. Read-only. Off by default.")
      .addToggle((t) => t.setValue(s.warnOutboundLinks).onChange(async (v) => { s.warnOutboundLinks = v; await save(); this.plugin.core.store.notify(); }));
    new Setting(el).setName("Show a status-bar item").setDesc("Shows the active folder’s state. Click it to sync.")
      .addToggle((t) => t.setValue(s.statusBar).onChange(async (v) => { s.statusBar = v; await save(); }));

    this.renderRemoteSettings(el);

    new Setting(el).setName("Safety").setHeading();
    new Setting(el).setName("Backup folder").setDesc("Where copies are saved before anything is deleted. Must be outside your vault. Empty uses a folder in your home directory.")
      .addText((t) => t.setPlaceholder("Default").setValue(s.backupDir).onChange(async (v) => { s.backupDir = v.trim(); await save(); }));

    new Setting(el).setName("Support").setHeading();
    new Setting(el).setName("Copy diagnostics").setDesc("Versions, modes and vault-relative paths. No absolute paths or credentials.")
      .addButton((b) => b.setButtonText("Copy").onClick(async () => { await navigator.clipboard.writeText(this.plugin.core.diagnostics()); new Notice("Diagnostics copied."); }));
  }
  /** Pull requests and the list of servers the plugin builds links for. */
  private renderRemoteSettings(el: HTMLElement): void {
    const s = this.plugin.prefs;
    const save = (): Promise<void> => this.plugin.saveSettings();

    new Setting(el).setName("Remote links and pull requests").setHeading();
    new Setting(el).setName("Show open pull requests")
      .setDesc("Lists open pull requests for the selected folder. This makes network calls: GitHub folders use the GitHub CLI and your gh login, and Forgejo folders call that server with the token you choose below. Off by default.")
      .addToggle((t) => t.setValue(s.showPullRequests).onChange(async (v) => { s.showPullRequests = v; await save(); await this.plugin.core.refreshPullRequests(); }));
    new Setting(el).setName("GitHub CLI")
      .setDesc("Leave empty to find gh automatically. Set a full path if it is installed somewhere unusual.")
      .addText((t) => t.setPlaceholder("gh").setValue(s.ghPath).onChange(async (v) => { s.ghPath = v.trim(); await save(); }));

    new Setting(el).setName("Self-hosted servers").setDesc("GitHub, GitLab, Bitbucket and Codeberg are built in. Add your own server so its remotes get links. A server not listed here gets no links.").setHeading();
    for (const h of s.customHosts) {
      const row = new Setting(el).setName(h.host).setDesc(`${KIND_NAMES[h.kind]}${h.webUrl ? ` at ${h.webUrl}` : ""}`);
      if (h.kind === "forgejo") {
        // The picker stores only the secret's name. The token itself stays in Obsidian's secret storage.
        row.addComponent((container) => new SecretComponent(this.app, container).setValue(h.tokenSecretId ?? "").onChange(async (id) => {
          h.tokenSecretId = id || undefined;
          await save();
        }));
        row.setDesc(`${KIND_NAMES[h.kind]}${h.webUrl ? ` at ${h.webUrl}` : ""}. Choose a secret holding an access token that can read pull requests; public repositories need none.`);
      }
      row.addExtraButton((b) => b.setIcon("trash").setTooltip(`Remove ${h.host}`).onClick(async () => {
        s.customHosts = s.customHosts.filter((x) => x.host !== h.host);
        await save();
        await refreshArchiveNotes(this.plugin.core);
        this.display();
      }));
    }

    const draft: { host: string; kind: HostKind; webUrl: string } = { host: "", kind: "forgejo", webUrl: "" };
    new Setting(el).setName("Add a server").setDesc("Its name, such as git.example.com, and what kind of server it is.")
      .addText((t) => t.setPlaceholder("git.example.com").onChange((v) => { draft.host = v; }))
      .addDropdown((d) => d.addOptions(KIND_NAMES).setValue(draft.kind).onChange((v) => { draft.kind = v as HostKind; }));
    new Setting(el).setName("Web address").setDesc("Only when it is not simply https://<name>, for example because it uses a port or a sub-folder. Optional.")
      .addText((t) => t.setPlaceholder("https://git.example.com:3000").onChange((v) => { draft.webUrl = v; }))
      .addButton((b) => b.setButtonText("Add").setCta().onClick(async () => {
        const problem = validateHostEntry({ host: draft.host, webUrl: draft.webUrl }, s.customHosts);
        if (problem) { new Notice(problem); return; }
        const webUrl = draft.webUrl.trim() ? normalizeWebUrl(draft.webUrl) : undefined;
        s.customHosts.push({ host: normalizeHostName(draft.host)!, kind: draft.kind, ...(webUrl ? { webUrl } : {}) });
        await save();
        await refreshArchiveNotes(this.plugin.core);
        this.display();
      }));
  }
}
