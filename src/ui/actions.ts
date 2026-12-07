import { spawn } from "node:child_process";
import { shell } from "electron";
import { Notice, TFile, type App, TFolder } from "obsidian";
import type { Core } from "../app";
import { describeError, type FolderSnapshot } from "../core/store";
import { renderCommitMessage } from "../core/commitMessage";
import { folderAbsPath, folderNotePath } from "../core/openTargets";
import { splitSparse } from "../core/sparse";
import { onPath, terminalCommand } from "../core/terminal";
import { GitError } from "../git/errors";
import { SparseEditModal } from "./sparseEdit";
import { ArchiveModal } from "./archiveDialog";
import { archiveCheck, archiveProject, restoreProject } from "../core/archiveProject";
import type { ArchivedProject } from "../settings";

/** Things the interface can open; implemented by the plugin so views stay decoupled from wizards. */
export interface Openers {
  openView(): Promise<void>;
  openSetup(path?: string): void;
  openFinish(id: string): void;
  openRepair(path: string, id?: string): void;
}

/**
 * Every user action, in one place, so the view, the commands, the status bar
 * and the context menus all behave and report the same way.
 */
export class Actions {
  /** Folder the user last picked in the view; the fallback for "active folder". */
  lastSelected: string | undefined;

  /** @param app Obsidian application. @param core Git services. @param open Wizard and view openers. */
  constructor(readonly app: App, readonly core: Core, readonly open: Openers) {}

  /** Shows a folder in the system's file manager. Says why in a notice when it cannot. */
  async showFolder(snap: FolderSnapshot): Promise<void> {
    const abs = folderAbsPath(this.core.host.vaultAbs, snap.folder.path);
    if (!abs) {
      new Notice("That folder is outside the vault, so it was not opened.");
      return;
    }
    // openPath reports a failure as text instead of throwing.
    const problem = await shell.openPath(abs);
    if (problem) new Notice(`Could not open the folder: ${problem}`, 8000);
  }

  /** Asks how to put a folder away, then does it. */
  archive(snap: FolderSnapshot): void {
    new ArchiveModal(this.app, snap.folder.path, archiveCheck(this.core, snap), async (remove) => {
      try {
        await archiveProject(this.core, snap, remove);
        new Notice(remove ? `Archived ${snap.folder.path}. Its files are in the backup folder, and a note with its links is in the vault.` : `Archived ${snap.folder.path}. Its files stay where they are.`, 8000);
      } catch (e) {
        new Notice(describeError(e), 10000);
      }
    }).open();
  }

  /** Brings an archived project back and says how it went. */
  async restore(rec: ArchivedProject): Promise<void> {
    new Notice(rec.removed ? `Restoring ${rec.folder.path}…` : `Restoring ${rec.folder.path}`);
    try {
      await restoreProject(this.core, rec);
      new Notice(`Restored ${rec.folder.path}.`);
    } catch (e) {
      new Notice(describeError(e), 10000);
    }
  }

  /** Opens the editor for which folders and files a partial folder includes, and applies the change. */
  async changeIncluded(snap: FolderSnapshot): Promise<void> {
    const repo = this.core.store.services(snap.folder, snap.state).repo;
    const current = await repo?.sparsePaths();
    if (!repo || !current) return;
    const { entries, specdevship } = splitSparse(current);
    new SparseEditModal(this.app, entries, specdevship, async (paths, sds) => {
      try {
        const { added, removed } = await repo.setSparsePaths(paths, sds);
        await this.core.store.refresh();
        new Notice(added.length + removed.length === 0 ? "Nothing changed." : `Now including ${paths.join(", ") || "only the SpecDevShip folders"}.`);
      } catch (e) {
        new Notice(describeError(e), 10000);
      }
    }).open();
  }

  /**
   * Opens a terminal in a folder. Starts only the terminal program, detached, with the
   * folder as its working directory: no shell, and the folder is never in a command line.
   */
  openTerminal(snap: FolderSnapshot): void {
    const abs = folderAbsPath(this.core.host.vaultAbs, snap.folder.path);
    if (!abs) {
      new Notice("That folder is outside the vault, so no terminal was opened.");
      return;
    }
    const cmd = terminalCommand(process.platform, this.core.host.settings.terminalPath, (p) => onPath(p));
    if (!cmd) {
      new Notice("No terminal program was found. Set one in the plugin's settings.", 8000);
      return;
    }
    try {
      const child = spawn(cmd.program, cmd.args, { cwd: abs, detached: true, stdio: "ignore", shell: false });
      // A program that does not exist is reported through this event, not by throwing.
      child.once("error", (e) => new Notice(`Could not start ${cmd.program}: ${e.message}`, 8000));
      child.unref();
    } catch (e) {
      new Notice(`Could not start ${cmd.program}: ${e instanceof Error ? e.message : String(e)}`, 8000);
    }
  }

  /** The folder's note, if it exists. */
  folderNote(snap: FolderSnapshot): TFile | undefined {
    const file = this.app.vault.getAbstractFileByPath(folderNotePath(snap.folder.path));
    return file instanceof TFile ? file : undefined;
  }

  /** Brings the folder's note to the front, in the tab that already shows it if there is one. */
  async openFolderNote(snap: FolderSnapshot): Promise<void> {
    const file = this.folderNote(snap);
    if (!file) return;
    const open = this.app.workspace.getLeavesOfType("markdown").find((l) => (l.view as { file?: TFile }).file?.path === file.path);
    if (open) await this.app.workspace.revealLeaf(open);
    else await this.app.workspace.getLeaf("tab").openFile(file);
  }

  /**
   * Creates the folder's empty note and opens it. Never replaces an existing note.
   * The new file is untracked in the folder's repository until the user commits it.
   */
  async createFolderNote(snap: FolderSnapshot): Promise<void> {
    if (!this.folderNote(snap)) {
      try {
        await this.app.vault.create(folderNotePath(snap.folder.path), "");
      } catch (e) {
        new Notice(`Could not create the folder note: ${e instanceof Error ? e.message : String(e)}`, 8000);
        return;
      }
    }
    await this.openFolderNote(snap);
  }

  /** Opens a note of the vault in Obsidian, by its vault-relative path. */
  async openNote(vaultPath: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(vaultPath);
    if (!(file instanceof TFile)) {
      new Notice("Obsidian does not have that note yet. Try again in a moment.");
      return;
    }
    await this.app.workspace.getLeaf("tab").openFile(file);
  }

  /** Tells the user about a failure in plain words and logs nothing sensitive. */
  fail(e: unknown): void {
    if (e instanceof GitError && e.kind === "Cancelled") {
      new Notice("Cancelled.");
      return;
    }
    new Notice(describeError(e), 8000);
  }

  /** The folder of the open note, else the one last selected, else the only folder, else none. */
  activeFolderId(): string | undefined {
    const path = this.app.workspace.getActiveFile()?.path;
    const inNote = path ? this.core.registry.containing(path) : undefined;
    if (inNote) return inNote.id;
    if (this.lastSelected && this.core.registry.get(this.lastSelected)) return this.lastSelected;
    const all = this.core.registry.list();
    return all.length === 1 ? all[0]!.id : undefined;
  }

  /** Runs `fn` and reports a failure; returns whether it worked. */
  async attempt(fn: () => Promise<void>): Promise<boolean> {
    try {
      await fn();
      return true;
    } catch (e) {
      this.fail(e);
      await this.core.store.refresh();
      return false;
    }
  }

  /** Sync one folder and say what happened. */
  async sync(id: string | undefined): Promise<void> {
    if (!id) return this.chooseFirst();
    await this.attempt(async () => {
      const r = await this.core.store.sync(id);
      new Notice(r.summary, r.stopped ? 10000 : 5000);
    });
  }

  /** Sync every folder; one summary notice. */
  async syncAll(): Promise<void> {
    if (this.core.registry.list().length === 0) return this.chooseFirst();
    const outcomes = await this.core.store.syncAll();
    const bad = outcomes.filter((o) => !o.ok);
    const lines = outcomes.map((o) => `${o.path}: ${o.ok ? o.result!.summary : o.error}`);
    new Notice(bad.length ? `Synced with ${bad.length} problem(s):\n${lines.join("\n")}` : `Synced ${outcomes.length} folder(s).\n${lines.join("\n")}`, 10000);
  }

  /** Fetch every folder (read-only). */
  async fetchAll(): Promise<void> {
    await this.attempt(async () => {
      await this.core.store.fetchAll();
      new Notice("Checked every folder for new changes.");
    });
  }

  /** Pull one folder. */
  async pull(snapshot: FolderSnapshot): Promise<void> {
    await this.attempt(async () => {
      const svc = this.core.store.services(snapshot.folder, snapshot.state);
      if (svc.subtree) {
        const ops = svc.subtree;
        const r = await this.core.store.trackPull(snapshot.folder, svc, () => ops.pull());
        new Notice(r.outcome === "conflict" ? `Pulled with conflicts in ${r.conflicts.length} file(s).` : r.outcome === "updated" ? "Pulled the latest." : "Already up to date.");
      } else if (svc.repo) {
        const repo = svc.repo;
        await repo.fetch();
        const r = await this.core.store.trackPull(snapshot.folder, svc, () => repo.pull(this.core.host.settings.pullStrategy));
        new Notice(r.outcome === "conflict" ? `Pulled with conflicts in ${r.conflicts.length} file(s).` : r.outcome === "updated" ? `Pulled ${r.commits} commit(s).` : "Already up to date.");
      }
      await this.core.store.refresh(snapshot.id);
    });
  }

  /** Push one folder. */
  async push(snapshot: FolderSnapshot): Promise<void> {
    await this.attempt(async () => {
      const svc = this.core.store.services(snapshot.folder, snapshot.state);
      if (svc.subtree) await svc.subtree.push();
      else if (svc.repo) await svc.repo.push();
      new Notice("Pushed.");
      await this.core.store.refresh(snapshot.id);
    });
  }

  /** Commit the staged changes of a folder. */
  async commit(snapshot: FolderSnapshot, message: string): Promise<boolean> {
    return this.attempt(async () => {
      const svc = this.core.store.services(snapshot.folder, snapshot.state);
      await (svc.repo ?? svc.parentRepo)!.commit(message);
      await this.core.store.refresh(snapshot.id);
    });
  }

  /** Suggested commit text from the template. */
  suggestMessage(snapshot: FolderSnapshot): string {
    const s = snapshot.status;
    const count = s ? s.staged.length || s.unstaged.length + s.untracked.length : 0;
    return renderCommitMessage(this.core.host.settings.commitTemplate, { folder: snapshot.folder.path.split("/").pop() ?? snapshot.folder.path, count, date: new Date() });
  }

  /** Nothing to act on yet: lead into setup. */
  private chooseFirst(): void {
    new Notice("No folders are set up yet. Opening the setup wizard.");
    this.open.openSetup();
  }

  /** Vault folders the user could set up, shallowest first, excluding managed ones. */
  candidateFolders(): string[] {
    const out: string[] = [];
    const walk = (f: TFolder): void => {
      for (const c of f.children) if (c instanceof TFolder && c.path !== this.app.vault.configDir) {
        if (!this.core.registry.containing(c.path)) out.push(c.path);
        walk(c);
      }
    };
    walk(this.app.vault.getRoot());
    return out;
  }
}
