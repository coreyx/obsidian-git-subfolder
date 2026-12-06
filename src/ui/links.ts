import { getLinkpath, TFile, type App, type CachedMetadata } from "obsidian";
import type { Core } from "../app";
import { diffLinks, type LinkProblem, type LinkRef } from "../core/linkReport";
import type { PullHooks, PullMoves } from "../core/store";
import type { ManagedFolder } from "../settings";

/** What the last pull did to the vault's links, for one folder. */
export interface LinkReport {
  folderId: string;
  /** When the check finished (milliseconds since 1970). */
  at: number;
  problems: LinkProblem[];
  /** Canvas files that mention a file this pull moved or removed; they are listed, never edited. */
  canvases: string[];
  /** Set when a very large pull was not checked, with how many files it moved. */
  skipped?: number;
}

/** Past this many moved files the check is skipped; a pull this large is a reorganisation to look at by hand. */
const MAX_MOVES = 2000;
/** How long to wait for Obsidian to notice files changed outside it. */
const INDEX_WAIT_MS = 12000;

const isExternal = (link: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(link);

/** Decodes `%20` and the like, leaving the text alone when it is not valid encoding. */
function decode(link: string): string {
  try {
    return decodeURIComponent(link);
  } catch {
    return link;
  }
}

/**
 * Looks at the vault's links just before and just after a pull. Everything it
 * does here is read-only: it reads Obsidian's link cache and compares. Editing
 * links is done separately, and only when the user asks.
 */
export class LinkWatcher {
  private before = new Map<string, LinkRef[]>();
  private reports = new Map<string, LinkReport>();

  /** @param app Obsidian application. @param core Git services, for settings and redraws. */
  constructor(private readonly app: App, private readonly core: Core) {}

  /** The hooks to give the folder store. */
  hooks(): PullHooks {
    return {
      before: (folder) => this.snapshot(folder),
      after: (folder, moves) => this.check(folder, moves),
    };
  }

  /** The last report for a folder, if the last pull that moved files was checked. */
  report(folderId: string): LinkReport | undefined {
    return this.reports.get(folderId);
  }

  /** Totals over every folder's report: numbers only, for diagnostics. */
  counts(): { broken: number; retargeted: number; removed: number; canvases: number } {
    const c = { broken: 0, retargeted: 0, removed: 0, canvases: 0 };
    for (const r of this.reports.values()) {
      c.canvases += r.canvases.length;
      for (const p of r.problems) c[p.kind] += 1;
    }
    return c;
  }

  /** Opens a note at a link, so the user lands where the problem is. */
  async openAt(source: string, offset: number): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(source);
    if (!(file instanceof TFile)) return;
    let line = 0;
    if (offset > 0) line = (await this.app.vault.cachedRead(file)).slice(0, offset).split("\n").length - 1;
    await this.app.workspace.getLeaf("tab").openFile(file, { eState: { line } });
  }

  /** Forgets a report once the user has dealt with it or dismissed it. */
  clear(folderId: string): void {
    if (this.reports.delete(folderId)) this.core.store.notify();
  }

  private enabled(): boolean {
    return this.core.host.settings.checkLinksAfterPull;
  }

  /** The links of one note as the cache has them, each with where it resolved to. */
  collect(source: string): LinkRef[] {
    const file = this.app.vault.getAbstractFileByPath(source);
    if (!(file instanceof TFile)) return [];
    const cache: CachedMetadata | null = this.app.metadataCache.getFileCache(file);
    if (!cache) return [];
    const out: LinkRef[] = [];
    const resolve = (link: string): string | undefined => {
      const path = getLinkpath(decode(link));
      return this.app.metadataCache.getFirstLinkpathDest(path, source)?.path;
    };
    for (const l of cache.links ?? []) {
      if (!isExternal(l.link)) out.push({ source, original: l.original, link: l.link, kind: "link", start: l.position.start.offset, target: resolve(l.link), display: l.displayText });
    }
    for (const e of cache.embeds ?? []) {
      if (!isExternal(e.link)) out.push({ source, original: e.original, link: e.link, kind: "embed", start: e.position.start.offset, target: resolve(e.link), display: e.displayText });
    }
    for (const f of cache.frontmatterLinks ?? []) {
      if (!isExternal(f.link)) out.push({ source, original: f.original, link: f.link, kind: "frontmatter", start: -1, target: resolve(f.link), display: f.displayText });
    }
    return out;
  }

  /** Notes that are inside the folder, or that link into it, as they are before the pull. */
  private relevantSources(folderPath: string): string[] {
    const prefix = `${folderPath.replace(/\/+$/, "")}/`;
    const sources = new Set<string>();
    for (const [source, targets] of Object.entries(this.app.metadataCache.resolvedLinks)) {
      if (source.startsWith(prefix) || Object.keys(targets).some((t) => t.startsWith(prefix))) sources.add(source);
    }
    for (const f of this.app.vault.getMarkdownFiles()) if (f.path.startsWith(prefix)) sources.add(f.path);
    return [...sources];
  }

  private async snapshot(folder: ManagedFolder): Promise<void> {
    if (!this.enabled()) return;
    const prefix = `${folder.path.replace(/\/+$/, "")}/`;
    const refs: LinkRef[] = [];
    for (const source of this.relevantSources(folder.path)) {
      for (const r of this.collect(source)) {
        // Only links that touch the folder: from a note inside it, or to a file inside it.
        if (source.startsWith(prefix) || (r.target?.startsWith(prefix) ?? false)) refs.push(r);
      }
    }
    this.before.set(folder.id, refs);
  }

  /** Waits until Obsidian has noticed the moved and removed files, then until its link cache has settled. */
  private async waitForIndex(moves: PullMoves): Promise<void> {
    const deadline = Date.now() + INDEX_WAIT_MS;
    const settled = (): boolean =>
      moves.moves.every((m) => !!this.app.vault.getAbstractFileByPath(m.to) && !this.app.vault.getAbstractFileByPath(m.from)) &&
      moves.removed.every((p) => !this.app.vault.getAbstractFileByPath(p));
    while (!settled() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
    await new Promise<void>((resolve) => {
      const ref = this.app.metadataCache.on("resolved", () => { this.app.metadataCache.offref(ref); clearTimeout(timer); resolve(); });
      const timer = setTimeout(() => { this.app.metadataCache.offref(ref); resolve(); }, 4000);
    });
  }

  /** Canvas files that still contain the old path of a file the pull moved or removed. */
  private async findCanvases(moves: PullMoves): Promise<string[]> {
    const olds = [...moves.moves.map((m) => m.from), ...moves.removed];
    if (olds.length === 0) return [];
    const found: string[] = [];
    for (const f of this.app.vault.getFiles().filter((x) => x.extension === "canvas")) {
      const text = await this.app.vault.cachedRead(f).catch(() => "");
      if (olds.some((o) => text.includes(o))) found.push(f.path);
    }
    return found;
  }

  private async check(folder: ManagedFolder, moves: PullMoves): Promise<void> {
    if (!this.enabled()) return;
    const before = this.before.get(folder.id) ?? [];
    this.before.delete(folder.id);
    if (moves.moves.length === 0 && moves.removed.length === 0) return;
    if (moves.moves.length > MAX_MOVES) {
      this.reports.set(folder.id, { folderId: folder.id, at: Date.now(), problems: [], canvases: [], skipped: moves.moves.length });
      this.core.store.notify();
      return;
    }
    await this.waitForIndex(moves);
    const moved = new Map(moves.moves.map((m) => [m.from, m.to] as const));
    const sources = new Set(before.map((r) => moved.get(r.source) ?? r.source));
    const after: LinkRef[] = [];
    for (const s of sources) after.push(...this.collect(s));
    const problems = diffLinks(before, after, moves.moves, moves.removed);
    const canvases = await this.findCanvases(moves);
    if (problems.length === 0 && canvases.length === 0) {
      this.reports.delete(folder.id);
    } else {
      this.reports.set(folder.id, { folderId: folder.id, at: Date.now(), problems, canvases });
    }
    this.core.store.notify();
  }
}
