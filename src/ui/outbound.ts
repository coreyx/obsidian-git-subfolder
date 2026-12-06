import { Notice, TFile, debounce, type App, type TAbstractFile } from "obsidian";
import type { Core } from "../app";
import { findOutbound, outboundKey, type OutboundLink } from "../core/outbound";
import type { ManagedFolder } from "../settings";
import type { LinkWatcher } from "./links";

/** How long after the last change to a note its links are looked at. */
const QUIET_MS = 2500;

/**
 * Warns when a note inside a managed folder links to a file outside it. Others who
 * receive the repository will not have that file. Read-only: nothing is ever edited.
 * Does nothing while the setting is off.
 */
export class OutboundMonitor {
  /** The last set of outside links each note raised a notice for, so a notice repeats only when the set changes. */
  private noticed = new Map<string, string>();
  private readonly pending = new Map<string, ReturnType<typeof debounce>>();

  /** @param watcher Supplies each note's links as the metadata cache has them. */
  constructor(private readonly app: App, private readonly core: Core, private readonly watcher: LinkWatcher) {}

  private enabled(): boolean {
    return this.core.host.settings.warnOutboundLinks;
  }

  /** The managed folder that contains a path, unless the user switched warnings off for it. */
  private watchedFolder(path: string): ManagedFolder | undefined {
    const f = this.core.registry.list().find((x) => path.startsWith(`${x.path.replace(/\/+$/, "")}/`));
    return f && !f.ignoreOutbound ? f : undefined;
  }

  /** Call from the metadata cache's `changed` event. */
  onChanged(file: TAbstractFile): void {
    if (!this.enabled() || !(file instanceof TFile) || file.extension !== "md" || !this.watchedFolder(file.path)) return;
    let run = this.pending.get(file.path);
    if (!run) {
      run = debounce(() => this.check(file.path), QUIET_MS, true);
      this.pending.set(file.path, run);
    }
    run();
  }

  private check(path: string): void {
    this.pending.delete(path);
    const folder = this.enabled() ? this.watchedFolder(path) : undefined;
    if (!folder) return;
    const links = findOutbound(this.watcher.collect(path), folder.path);
    const key = outboundKey(links);
    if (key === (this.noticed.get(path) ?? "")) return;
    this.noticed.set(path, key);
    if (links.length > 0) {
      new Notice(`${path} links to ${links.length} file${links.length === 1 ? "" : "s"} outside ${folder.path}. Others who get this repository will not have ${links.length === 1 ? "it" : "them"}.`, 8000);
    }
    this.core.store.notify();
  }

  /** Every outside link in a folder's notes right now, for the view. */
  list(folder: ManagedFolder): OutboundLink[] {
    if (!this.enabled() || folder.ignoreOutbound) return [];
    const prefix = `${folder.path.replace(/\/+$/, "")}/`;
    const out: OutboundLink[] = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (f.path.startsWith(prefix)) out.push(...findOutbound(this.watcher.collect(f.path), folder.path));
    }
    return out;
  }

  /** Stops warning for one folder, now and in future. */
  async ignoreFolder(folder: ManagedFolder): Promise<void> {
    folder.ignoreOutbound = true;
    await this.core.host.save();
    this.core.store.notify();
  }

  /** Cancels waiting checks (plugin unload). */
  dispose(): void {
    this.pending.clear();
  }
}
