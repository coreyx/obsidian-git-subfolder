import { getLinkpath, Notice, TFile, type App, type CachedMetadata } from "obsidian";
import type { Core } from "../app";
import { diffLinks, planRewrites, type LinkProblem, type LinkRef, type Rewrite } from "../core/linkReport";
import { aliasOf, formatLink, isEmbed, styleOf } from "../core/linkText";
import type { PullHooks, PullMoves } from "../core/store";
import type { LinkFixRecord, ManagedFolder } from "../settings";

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

  /**
   * Whether the vault's own "Automatically update internal links" is on. The plugin edits links
   * only when it is: switching it off is how a user says "do not touch my links".
   */
  editingAllowed(): boolean {
    const vault = this.app.vault as unknown as { getConfig(key: string): unknown };
    return vault.getConfig("alwaysUpdateLinks") === true;
  }

  /**
   * The text changes that would repair a folder's report: only links whose new place is known
   * from a Git rename, and, unless the user chose otherwise, only notes outside the folder.
   */
  plan(folderId: string): Rewrite[] {
    const report = this.reports.get(folderId);
    const folder = this.core.registry.get(folderId);
    if (!report || !folder) return [];
    const prefix = `${folder.path.replace(/\/+$/, "")}/`;
    const inScope = report.problems.filter((p) => this.core.host.settings.fixLinksInFolder || !p.ref.source.startsWith(prefix));
    return planRewrites(inScope, (req) => {
      const file = this.app.vault.getAbstractFileByPath(req.target);
      if (!(file instanceof TFile)) return undefined;
      const style = styleOf(req.original);
      // A wikilink drops the .md extension; a Markdown link keeps it.
      const linktext = this.app.metadataCache.fileToLinktext(file, req.source, style === "wiki");
      return formatLink({ style, embed: isEmbed(req.original), linktext, subpath: req.subpath, alias: aliasOf(req.original), fallbackName: file.basename });
    });
  }

  /**
   * Writes the given changes, one note at a time. A link is changed only if its original text
   * is still where it was recorded (or appears exactly once); anything else is skipped.
   * @returns what was changed and how many were skipped.
   */
  async apply(rewrites: readonly Rewrite[]): Promise<{ applied: LinkFixRecord["changes"]; skipped: number }> {
    const applied: LinkFixRecord["changes"] = [];
    let skipped = 0;
    const bySource = new Map<string, Rewrite[]>();
    for (const r of rewrites) bySource.set(r.source, [...(bySource.get(r.source) ?? []), r]);
    for (const [source, list] of bySource) {
      const file = this.app.vault.getAbstractFileByPath(source);
      if (!(file instanceof TFile)) { skipped += list.length; continue; }
      await this.app.vault.process(file, (text) => {
        const edits: { at: number; r: Rewrite }[] = [];
        for (const r of list) {
          let at = text.startsWith(r.original, r.start) ? r.start : -1;
          if (at < 0) {
            const first = text.indexOf(r.original);
            if (first >= 0 && text.indexOf(r.original, first + 1) < 0) at = first;
          }
          if (at < 0) skipped++;
          else edits.push({ at, r });
        }
        // Last edit first, so earlier positions stay valid.
        let out = text;
        for (const e of edits.sort((a, b) => b.at - a.at)) {
          out = out.slice(0, e.at) + e.r.replacement + out.slice(e.at + e.r.original.length);
        }
        // Where each new link ends up: its old place, shifted by the changes in length before it.
        let shift = 0;
        for (const e of edits.sort((a, b) => a.at - b.at)) {
          applied.push({ source, original: e.r.original, replacement: e.r.replacement, start: e.at + shift });
          shift += e.r.replacement.length - e.r.original.length;
        }
        return out;
      });
    }
    return { applied, skipped };
  }

  /** True when there is a repair to undo. */
  canUndo(): boolean {
    return (this.core.host.settings.lastLinkFix?.changes.length ?? 0) > 0;
  }

  /**
   * Puts the last repair's links back as they were. A link is restored only if the note
   * still holds the new text exactly where the repair put it.
   */
  async undo(): Promise<void> {
    const record = this.core.host.settings.lastLinkFix;
    if (!record) return;
    let restored = 0;
    let skipped = 0;
    const bySource = new Map<string, LinkFixRecord["changes"]>();
    for (const c of record.changes) bySource.set(c.source, [...(bySource.get(c.source) ?? []), c]);
    for (const [source, list] of bySource) {
      const file = this.app.vault.getAbstractFileByPath(source);
      if (!(file instanceof TFile)) { skipped += list.length; continue; }
      await this.app.vault.process(file, (text) => {
        let out = text;
        for (const c of [...list].sort((a, b) => b.start - a.start)) {
          if (out.startsWith(c.replacement, c.start)) {
            out = out.slice(0, c.start) + c.original + out.slice(c.start + c.replacement.length);
            restored++;
          } else skipped++;
        }
        return out;
      });
    }
    delete this.core.host.settings.lastLinkFix;
    await this.core.host.save();
    new Notice(`Restored ${restored} link${restored === 1 ? "" : "s"}${skipped ? `; ${skipped} left alone because the note changed` : ""}.`);
    this.core.store.notify();
  }

  /** Repairs the chosen changes, then drops the fixed links from the report. */
  async fix(folderId: string, chosen: readonly Rewrite[]): Promise<void> {
    const { applied, skipped } = await this.apply(chosen);
    const done = new Set(applied.map((r) => `${r.source}\0${r.original}`));
    if (applied.length > 0) {
      this.core.host.settings.lastLinkFix = { at: Date.now(), changes: applied };
      await this.core.host.save();
    }
    const report = this.reports.get(folderId);
    if (report) {
      report.problems = report.problems.filter((p) => !done.has(`${p.ref.source}\0${p.ref.original}`));
      if (report.problems.length === 0 && report.canvases.length === 0) this.reports.delete(folderId);
    }
    const notes = new Set(applied.map((r) => r.source)).size;
    new Notice(`Fixed ${applied.length} link${applied.length === 1 ? "" : "s"} in ${notes} note${notes === 1 ? "" : "s"}${skipped ? `; ${skipped} skipped because the note changed` : ""}.`);
    this.core.store.notify();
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
    // Only when asked for, and only if Obsidian's own link updating is on.
    if (this.core.host.settings.fixLinksAutomatically && this.editingAllowed() && this.reports.has(folder.id)) {
      const rewrites = this.plan(folder.id);
      if (rewrites.length > 0) await this.fix(folder.id, rewrites);
    }
  }
}
