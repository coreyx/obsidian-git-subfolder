import { ItemView, Menu, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import type { Core } from "../app";
import { attentionOf, byAttention } from "../core/attention";
import type { FolderSnapshot } from "../core/store";
import { latestRows } from "../core/latest";
import { folderNotePath, noteVaultPath } from "../core/openTargets";
import { describePullRequestState } from "../core/prs";
import { branchUrlFor, hostOfRemote, parseRemote, remoteBranchOf, remoteUrlFor, siteName } from "../core/remoteLinks";
import type { HostKind } from "../settings";
import { UnpushedPointerError } from "../core/submodule";
import type { StatusChange } from "../git/parse";
import { UserError } from "../git/errors";
import type { Actions } from "./actions";
import { badge, banner, button, changeLabel, changeLetter, disabledLink, externalLink, modeLabel, relativeTime, renderDiff } from "./components";
import { splitSparse } from "../core/sparse";
import { confirmDialog } from "./confirm";
import { LinkFixModal } from "./linkFix";
import type { LinkWatcher } from "./links";
import type { OutboundMonitor } from "./outbound";

/** Identifier Obsidian uses for the view. */
export const VIEW_TYPE = "git-subfolder-view";

/**
 * The main panel: one folder at a time, with Sync as the primary action. It
 * holds only presentation state (selection, open diffs, the commit text) and
 * redraws whenever the folder store changes.
 */
export class GitSubfolderView extends ItemView {
  private selectedId: string | undefined;
  /** Whether the Archived section is unfolded, kept across redraws. */
  private archivedOpen = false;
  private commitText = "";
  private commitTouched = false;
  private openDiffs = new Set<string>();
  private unsubscribe?: () => void;
  private frame = 0;

  /** @param leaf Workspace leaf. @param core Git services. @param actions User actions. */
  constructor(leaf: WorkspaceLeaf, private readonly core: Core, private readonly actions: Actions, private readonly links: LinkWatcher, private readonly outbound: OutboundMonitor) {
    super(leaf);
  }

  override getViewType(): string { return VIEW_TYPE; }
  override getDisplayText(): string { return "Git Subfolder"; }
  override getIcon(): string { return "git-branch"; }

  override async onOpen(): Promise<void> {
    this.contentEl.addClass("gsf-view");
    this.unsubscribe = this.core.store.subscribe(() => this.scheduleRender());
    // The folder note button shows "Open" or "Create", so it must follow notes appearing and disappearing.
    const noteChanged = (file: { path: string }): void => {
      const snap = this.current();
      if (snap && file.path === folderNotePath(snap.folder.path)) this.scheduleRender();
    };
    this.registerEvent(this.app.vault.on("create", noteChanged));
    this.registerEvent(this.app.vault.on("delete", noteChanged));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => { noteChanged(file); noteChanged({ path: oldPath }); }));
    this.selectedId = this.actions.activeFolderId() ?? this.core.registry.list()[0]?.id;
    this.render();
  }

  override async onClose(): Promise<void> {
    this.unsubscribe?.();
    cancelAnimationFrame(this.frame);
  }

  /** Selects a folder from outside (commands, the file menu). */
  select(id: string): void {
    this.selectedId = id;
    this.actions.lastSelected = id;
    this.commitTouched = false;
    this.openDiffs.clear();
    this.render();
  }

  /** Coalesces bursts of store events into one redraw. */
  private scheduleRender(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.render());
  }

  private current(): FolderSnapshot | undefined {
    const all = this.core.store.all();
    return all.find((s) => s.id === this.selectedId) ?? all[0];
  }

  /** Draws everything. Keeps the commit box's focus and caret across redraws. */
  render(): void {
    const el = this.contentEl;
    const active = el.querySelector<HTMLTextAreaElement>("textarea.gsf-commit-text");
    const hadFocus = !!active && document.activeElement === active;
    const caret = active?.selectionStart ?? null;
    el.empty();

    const snap = this.current();
    this.selectedId = snap?.id;
    this.renderHeader(el, snap);
    this.renderEnvBanners(el);
    if (!snap) {
      this.renderEmpty(el);
      this.renderArchived(el);
      return;
    }
    this.renderFolder(el, snap);
    this.renderArchived(el);

    if (hadFocus) {
      const box = el.querySelector<HTMLTextAreaElement>("textarea.gsf-commit-text");
      box?.focus();
      if (box && caret !== null) box.setSelectionRange(caret, caret);
    }
  }

  private renderHeader(el: HTMLElement, snap: FolderSnapshot | undefined): void {
    const head = el.createDiv({ cls: "gsf-header" });
    const all = this.core.store.all();
    if (all.length > 0) {
      const select = head.createEl("select", { cls: "dropdown gsf-folder-select", attr: { "aria-label": "Folder" } });
      for (const s of byAttention(all)) {
        const a = attentionOf(s);
        const opt = select.createEl("option", { text: `${a.marker} ${s.folder.path}`, value: s.id });
        opt.title = a.text;
        if (s.id === snap?.id) opt.selected = true;
      }
      select.addEventListener("change", () => this.select(select.value));
      if (snap) {
        const exists = !!this.actions.folderNote(snap);
        button(head, exists
          ? { icon: "folder-symlink", label: `Open the folder note for ${snap.folder.path}`, cls: "gsf-foldernote", onClick: () => this.actions.openFolderNote(snap) }
          : { icon: "file-plus", label: `Create a folder note for ${snap.folder.path}`, cls: "gsf-foldernote", onClick: () => this.actions.createFolderNote(snap) });
      }
    } else head.createSpan({ cls: "gsf-title", text: "Git Subfolder" });
    if (snap) badge(head, modeLabel(snap.folder.mode), snap.folder.mode === "independent" ? "unlink" : snap.folder.mode === "submodule" ? "git-fork" : "git-merge", `${modeLabel(snap.folder.mode)} mode`);

    const sync = button(head, {
      text: this.syncText(snap), icon: snap?.busy === "sync" ? "loader" : "refresh-cw", primary: true, cls: "gsf-sync",
      label: "Sync: fetch, pull and push", disabled: !snap || !!snap.busy || this.core.busy,
      onClick: () => this.actions.sync(snap?.id),
    });
    if (snap?.busy === "sync") {
      sync.addClass("is-busy");
      button(head, { icon: "x", label: "Cancel the running sync", onClick: () => this.core.store.cancel(snap.id) });
    }
    button(head, { icon: "refresh-ccw", label: "Check for new changes", disabled: this.core.registry.list().length === 0, onClick: () => this.core.store.fetchAll() });
    button(head, { icon: "more-horizontal", label: "More actions", onClick: (ev) => this.openMenu(ev, snap) });
  }

  /** `Sync  ↓2 ↑1`, spelled so the numbers are readable without the arrows. */
  private syncText(snap: FolderSnapshot | undefined): string {
    if (!snap) return "Sync";
    const parts: string[] = [];
    if (snap.behind > 0) parts.push(`↓${snap.behind}`);
    if (snap.ahead > 0) parts.push(`↑${snap.ahead}`);
    return parts.length ? `Sync ${parts.join(" ")}` : "Sync";
  }

  private openMenu(ev: MouseEvent, snap: FolderSnapshot | undefined): void {
    const menu = new Menu();
    menu.addItem((i) => i.setTitle("Set up another folder…").setIcon("folder-plus").onClick(() => this.actions.open.openSetup()));
    if (snap) {
      menu.addItem((i) => i.setTitle("Show folder in system explorer").setIcon("folder-open").onClick(() => void this.actions.showFolder(snap)));
      menu.addItem((i) => i.setTitle("Open in terminal").setIcon("terminal").onClick(() => this.actions.openTerminal(snap)));
      menu.addItem((i) => i.setTitle("Archive…").setIcon("archive").onClick(() => this.actions.archive(snap)));
      menu.addItem((i) => i.setTitle("Finish, or stop managing, this folder…").setIcon("flag").onClick(() => this.actions.open.openFinish(snap.id)));
      const svc = this.core.store.services(snap.folder, snap.state);
      if (snap.sparse) menu.addItem((i) => i.setTitle("Change included folders…").setIcon("list-filter").onClick(() => void this.actions.changeIncluded(snap)));
      if (svc.repo) menu.addItem((i) => i.setTitle("Switch branch…").setIcon("git-branch").onClick(() => void this.pickBranch(snap, { x: ev.clientX, y: ev.clientY })));
      menu.addItem((i) => i.setTitle("Why is it in this state?").setIcon("help-circle").onClick(() => new Notice(snap.state.reasons.join(". ") || "No details.", 8000)));
    }
    menu.addItem((i) => i.setTitle("Copy diagnostics").setIcon("clipboard").onClick(async () => { await navigator.clipboard.writeText(this.core.diagnostics()); new Notice("Diagnostics copied."); }));
    menu.showAtMouseEvent(ev);
  }

  /** Shows the branch list where the "…" menu was opened, so it appears next to what was clicked. */
  private async pickBranch(snap: FolderSnapshot, at: { x: number; y: number }): Promise<void> {
    const svc = this.core.store.services(snap.folder, snap.state);
    if (!svc.repo) return;
    await this.actions.attempt(async () => {
      const branches = await svc.repo!.branches();
      const menu = new Menu();
      for (const b of branches) menu.addItem((i) => i.setTitle(b.name).setChecked(b.current).onClick(() => void this.actions.attempt(async () => { await svc.repo!.switchBranch(b.name); await this.core.store.refresh(snap.id); })));
      menu.showAtPosition(at);
    });
  }

  private renderEnvBanners(el: HTMLElement): void {
    const area = el.createDiv({ cls: "gsf-banners" });
    for (const issue of this.core.env.issues) banner(area, issue.code === "git-missing" ? "error" : "warning", issue.message);
    if (this.core.discovered.length > 0) {
      const list = this.core.discovered.join(", ");
      banner(area, "info", `Found ${this.core.discovered.length} submodule(s) in your vault that Git Subfolder is not managing yet: ${list}.`, [{ text: "Add them", icon: "plus", primary: true, onClick: () => this.actions.attempt(async () => { await this.core.adoptDiscovered(); }) }]);
    }
    for (const n of this.core.notices()) banner(area, n.severity === "warning" ? "warning" : "info", n.message);
  }

  /** The "Archived" list: projects put away, each with its remote links and a way back. Folded away until opened. */
  private renderArchived(el: HTMLElement): void {
    const list = this.core.host.settings.archived;
    if (list.length === 0) return;
    const section = el.createEl("details", { cls: "gsf-card gsf-archived" });
    section.open = this.archivedOpen;
    section.addEventListener("toggle", () => { this.archivedOpen = section.open; });
    section.createEl("summary", { text: `Archived (${list.length})` });
    for (const rec of list) {
      const row = section.createDiv({ cls: "gsf-archived-row" });
      row.createSpan({ cls: "gsf-archived-path", text: rec.folder.path });
      row.createSpan({ cls: "gsf-dim", text: rec.removed ? " files removed" : " files kept" });
      const parsed = rec.remoteUrl ? parseRemote(rec.remoteUrl, this.core.host.settings) : undefined;
      if (parsed) externalLink(row, { text: siteName(parsed), href: remoteUrlFor(parsed), label: `Open ${rec.folder.path} on ${siteName(parsed)}` });
      button(row, { icon: "archive-restore", label: `Restore ${rec.folder.path}`, onClick: () => void this.actions.restore(rec) });
    }
  }

  private renderEmpty(el: HTMLElement): void {
    const box = el.createDiv({ cls: "gsf-empty" });
    setIcon(box.createDiv({ cls: "gsf-empty-icon" }), "git-branch");
    box.createEl("h3", { text: "Keep a folder in its own Git repository" });
    box.createEl("p", { text: "Set up a folder of your vault as a separate repository, for example one an AI agent works in, and sync it with a remote in one click. Your vault’s own backups are never touched." });
    button(box, { text: "Set up a folder", icon: "folder-plus", primary: true, onClick: () => this.actions.open.openSetup() });
  }

  private renderFolder(el: HTMLElement, snap: FolderSnapshot): void {
    const area = el.querySelector(".gsf-banners") as HTMLElement;
    for (const w of snap.state.warnings) {
      const fixable = snap.state.kind === "exposed" || snap.state.kind === "broken-gitlink";
      banner(area, "warning", w.message, fixable ? [{ text: "Make independent", icon: "wrench", primary: true, onClick: () => this.actions.open.openRepair(snap.folder.path, snap.id) }] : []);
    }
    if (snap.error) banner(area, "error", snap.error);
    if (["missing", "plain", "not-applicable"].includes(snap.state.kind)) {
      banner(area, "info", snap.state.kind === "missing" ? "This folder no longer exists in the vault." : "This folder is not set up yet.", [{ text: "Set up", onClick: () => this.actions.open.openSetup(snap.folder.path) }]);
      return;
    }
    const st = snap.status;
    if (st?.conflicts.length) {
      banner(area, "error", `Merge conflicts in ${st.conflicts.length} file(s): ${st.conflicts.map((c) => c.path).join(", ")}. Resolve them in your editor, then stage and commit, or abort the merge.`, [{ text: "Abort merge", icon: "undo", onClick: () => this.abortMerge(snap) }]);
    }
    this.renderLinkReport(el, snap);
    this.renderOutbound(el, snap);
    if (st) this.renderBranchLine(el, snap);
    this.renderRemoteLine(el, snap);
    this.renderLatestCommits(el, snap);
    this.renderModeCard(el, snap);
    this.renderIncoming(el, snap);
    this.renderPullRequests(el, snap);
    if (st) {
      this.renderChanges(el, snap);
      this.renderCommit(el, snap);
    }
    const row = el.createDiv({ cls: "gsf-actions" });
    button(row, { text: "Pull", icon: "arrow-down", disabled: !!snap.busy, onClick: () => this.actions.pull(snap) });
    button(row, { text: "Push", icon: "arrow-up", disabled: !!snap.busy, onClick: () => this.actions.push(snap) });
  }

  /** The branch, as a link to that branch on the remote when it has been pushed, with how far it is from the remote. */
  private renderBranchLine(el: HTMLElement, snap: FolderSnapshot): void {
    const st = snap.status!;
    const line = el.createDiv({ cls: "gsf-branchline" });
    setIcon(line.createSpan(), "git-branch");
    const parsed = snap.links?.parsed;
    const head = st.branch.head;
    // A subtree folder shows the vault repository's branch, which is not a branch of the folder's own remote.
    if (!head) line.createSpan({ text: "(not on a branch)" });
    else if (parsed && snap.state.kind !== "subtree") {
      const remoteBranch = remoteBranchOf(st.branch.upstream, snap.links?.name);
      const url = remoteBranch ? branchUrlFor(parsed, remoteBranch) : undefined;
      if (remoteBranch && url) externalLink(line, { text: head, href: url, label: `Open branch ${remoteBranch} on ${siteName(parsed)}` });
      else disabledLink(line, head, "This branch is not on the remote yet, so it has no page there.");
    } else line.createSpan({ text: head });
    if (st.branch.upstream) line.createSpan({ cls: "gsf-dim", text: `tracking ${st.branch.upstream}` });
    line.createSpan({ cls: "gsf-dim", text: `ahead ${snap.ahead}, behind ${snap.behind}${snap.behindIncluded !== undefined && snap.behind > 0 ? ` (${snap.behindIncluded} in the included folders)` : ""}` });
    if (snap.sparse) {
      const split = splitSparse(snap.sparse);
      const names = [...split.entries, ...(split.specdevship ? ["SpecDevShip folders"] : [])];
      line.createSpan({ cls: "gsf-dim", text: `Only: ${names.join(", ")}` });
    }
  }

  /** Where the remote lives: a link when the server is known, otherwise its address and a way to add the server. */
  private renderRemoteLine(el: HTMLElement, snap: FolderSnapshot): void {
    const links = snap.links;
    const row = el.createDiv({ cls: "gsf-remoteline" });
    setIcon(row.createSpan(), "globe");
    if (!links) {
      row.createSpan({ cls: "gsf-dim", text: "No remote set up" });
      return;
    }
    const parsed = links.parsed;
    if (parsed) {
      externalLink(row, { text: parsed.path, href: remoteUrlFor(parsed), label: `Open ${parsed.path} on ${siteName(parsed)}` });
      row.createSpan({ cls: "gsf-dim", text: `on ${siteName(parsed)}` });
      const rec = snap.folder.subtree;
      const url = snap.state.kind === "subtree" && rec ? branchUrlFor(parsed, rec.branch) : undefined;
      if (rec && url) {
        row.createSpan({ cls: "gsf-dim", text: "branch" });
        externalLink(row, { text: rec.branch, href: url, label: `Open branch ${rec.branch} on ${siteName(parsed)}` });
      }
      return;
    }
    row.createSpan({ text: links.url });
    const host = hostOfRemote(links.url);
    if (!host) {
      row.createSpan({ cls: "gsf-dim", text: "No web page to link to" });
      return;
    }
    row.createSpan({ cls: "gsf-dim", text: "Server not listed, so no links." });
    button(row, { text: `Add ${host}…`, icon: "link", label: `Add ${host} as a server so its remotes get links`, onClick: (ev) => this.chooseHostKind(ev, host) });
  }

  /** Two rows: the commit this folder is on, and the remote's latest. A hash links to its page on the remote when it has one. */
  private renderLatestCommits(el: HTMLElement, snap: FolderSnapshot): void {
    const rows = latestRows(snap.links, snap.latest, snap.state.kind === "subtree");
    if (rows.length === 0) return;
    const parsed = snap.links?.parsed;
    const box = el.createDiv({ cls: "gsf-latest" });
    for (const r of rows) {
      const row = box.createDiv({ cls: "gsf-commit-row" });
      row.createSpan({ cls: "gsf-commit-label", text: r.label });
      if (r.href && parsed) externalLink(row, { text: r.shortSha, href: r.href, label: `Open commit ${r.shortSha} on ${siteName(parsed)}`, cls: "gsf-hash", icon: false });
      else disabledLink(row, r.shortSha, r.why ?? "No page to link to.", "gsf-hash");
      if (r.subject) row.createSpan({ cls: "gsf-commit-subject", text: r.subject });
      const when = relativeTime(r.time);
      const dim = [when, r.note].filter(Boolean).join(", ");
      if (dim) row.createSpan({ cls: "gsf-dim", text: dim });
    }
  }

  /** Open pull requests, when the setting is on: a list of links, or one sentence saying why there is no list. */
  private renderPullRequests(el: HTMLElement, snap: FolderSnapshot): void {
    if (!this.core.host.settings.showPullRequests) return;
    const view = this.core.store.pullRequestView(snap.id);
    const parsed = snap.links?.parsed;
    const card = el.createDiv({ cls: "gsf-card gsf-prs" });
    const head = card.createDiv({ cls: "gsf-prs-head" });
    const count = view.state?.kind === "ok" ? ` (${view.state.items.length})` : "";
    head.createEl("h4", { text: `Pull requests${count}` });
    button(head, { icon: view.loading ? "loader" : "refresh-cw", label: "Refresh pull requests", disabled: view.loading, onClick: () => this.core.refreshPullRequests(snap.id) });

    if (!view.state) {
      card.createEl("p", { cls: "gsf-dim", text: view.loading ? "Looking up pull requests…" : "Not looked up yet. Press Refresh, or sync." });
      return;
    }
    const problem = describePullRequestState(view.state, parsed);
    if (problem) {
      card.createEl("p", { cls: view.state.kind === "error" ? "gsf-warn-text" : "", text: problem });
    } else if (view.state.kind === "ok") {
      if (view.state.items.length === 0) card.createEl("p", { cls: "gsf-dim", text: "No open pull requests." });
      const list = card.createEl("ul", { cls: "gsf-pr-list" });
      for (const pr of view.state.items) {
        const li = list.createEl("li", { cls: "gsf-pr" });
        const title = pr.title || "(no title)";
        // The title is untrusted text from the remote; it is only ever set as text.
        if (pr.url && parsed) externalLink(li, { text: `#${pr.number} ${title}`, href: pr.url, label: `Open pull request ${pr.number}: ${title} on ${siteName(parsed)}`, icon: false, cls: "gsf-pr-link" });
        else li.createSpan({ cls: "gsf-pr-link", text: `#${pr.number} ${title}` });
        const meta = li.createDiv({ cls: "gsf-pr-meta gsf-dim" });
        if (pr.draft) badge(meta, "Draft");
        const who = [pr.author && `by ${pr.author}`, pr.branch && `from ${pr.branch}`].filter(Boolean).join(" ");
        if (who) meta.createSpan({ text: who });
      }
    }
    if (view.at) card.createEl("p", { cls: "gsf-dim gsf-prs-when", text: `Checked ${relativeTime(Math.floor(view.at / 1000))}.` });
  }

  /** Links from this folder's notes to files outside it, when the warning is on. */
  private renderOutbound(el: HTMLElement, snap: FolderSnapshot): void {
    const links = this.outbound.list(snap.folder);
    if (links.length === 0) return;
    const card = el.createDiv({ cls: "gsf-card gsf-links" });
    const head = card.createDiv({ cls: "gsf-prs-head" });
    head.createEl("h4", { text: "Links that leave this folder" });
    button(head, { icon: "bell-off", label: "Don't warn for this folder", onClick: () => this.outbound.ignoreFolder(snap.folder) });
    card.createEl("p", { text: "Others who get this repository will not have these files, so the links will break for them." });
    const list = card.createEl("ul", { cls: "gsf-pr-list" });
    for (const l of links.slice(0, 40)) {
      const li = list.createEl("li", { cls: "gsf-pr" });
      button(li, { text: `${l.source}: ${l.original}`, cls: "gsf-file-btn", label: `Open ${l.source} at this link`, onClick: () => this.links.openAt(l.source, l.start) });
      li.createDiv({ cls: "gsf-pr-meta gsf-dim", text: `points at ${l.target}` });
    }
    if (links.length > 40) card.createEl("p", { cls: "gsf-dim", text: `And ${links.length - 40} more.` });
  }

  /** After a pull that moved files: links that stopped working or now point at another note. Read-only. */
  private renderLinkReport(el: HTMLElement, snap: FolderSnapshot): void {
    const report = this.links.report(snap.id);
    if (!report && this.links.canUndo()) {
      const row = el.createDiv({ cls: "gsf-remoteline" });
      row.createSpan({ cls: "gsf-dim", text: "Links were fixed after the last pull." });
      button(row, { text: "Undo last link fix", icon: "undo-2", onClick: () => this.links.undo() });
    }
    if (!report) return;
    const card = el.createDiv({ cls: "gsf-card gsf-links" });
    const head = card.createDiv({ cls: "gsf-prs-head" });
    head.createEl("h4", { text: "Links need attention" });
    button(head, { icon: "x", label: "Dismiss the link report", onClick: () => this.links.clear(snap.id) });
    if (report.skipped) {
      card.createEl("p", { text: `This pull moved ${report.skipped} files, too many to check. Check your links by hand.` });
      return;
    }
    const count = (k: string): number => report.problems.filter((p) => p.kind === k).length;
    const parts = [
      count("broken") && `${count("broken")} no longer work`,
      count("retargeted") && `${count("retargeted")} now point at a different note`,
      count("removed") && `${count("removed")} point at a file the pull removed`,
    ].filter(Boolean);
    if (parts.length) card.createEl("p", { text: `The last pull moved files, and ${parts.join(", ")}.` });
    const rewrites = this.links.plan(snap.id);
    if (rewrites.length > 0 && this.links.editingAllowed()) {
      button(card, { text: `Fix ${rewrites.length} link${rewrites.length === 1 ? "" : "s"}…`, icon: "wrench", primary: true, onClick: () => new LinkFixModal(this.app, rewrites, (chosen) => this.links.fix(snap.id, chosen)).open() });
    } else if (rewrites.length > 0) {
      card.createEl("p", { cls: "gsf-dim", text: "Obsidian's “Automatically update internal links” is off, so the plugin will not edit your links." });
    }
    const list = card.createEl("ul", { cls: "gsf-pr-list" });
    for (const p of report.problems.slice(0, 40)) {
      const li = list.createEl("li", { cls: "gsf-pr" });
      const what = p.kind === "broken" ? "no longer works" : p.kind === "retargeted" ? `now points at ${p.nowPoints}` : "its file was removed";
      button(li, { text: `${p.ref.source}: ${p.ref.original}`, cls: "gsf-file-btn", label: `Open ${p.ref.source} at this link`, onClick: () => this.links.openAt(p.ref.source, p.ref.start) });
      li.createDiv({ cls: "gsf-pr-meta gsf-dim", text: what });
    }
    if (report.problems.length > 40) card.createEl("p", { cls: "gsf-dim", text: `And ${report.problems.length - 40} more.` });
    if (this.links.canUndo()) button(card, { text: "Undo last link fix", icon: "undo-2", onClick: () => this.links.undo() });
    if (report.canvases.length > 0) card.createEl("p", { cls: "gsf-dim", text: `Canvas files that mention a moved file (they are not edited): ${report.canvases.join(", ")}.` });
  }

  /** Asks what kind of server an unlisted host is, then adds it to the settings. */
  private chooseHostKind(ev: MouseEvent, host: string): void {
    const menu = new Menu();
    const kinds: [HostKind, string][] = [["forgejo", "Forgejo or Gitea"], ["github", "GitHub Enterprise"], ["gitlab", "GitLab"], ["bitbucket", "Bitbucket"]];
    for (const [kind, name] of kinds) {
      menu.addItem((i) => i.setTitle(`Treat ${host} as ${name}`).onClick(async () => {
        const problem = await this.core.addHost(host, kind);
        if (problem) new Notice(problem);
      }));
    }
    menu.showAtMouseEvent(ev);
  }

  private renderModeCard(el: HTMLElement, snap: FolderSnapshot): void {
    const svc = this.core.store.services(snap.folder, snap.state);
    if (snap.state.kind === "submodule") {
      const card = el.createDiv({ cls: "gsf-card" });
      card.createEl("h4", { text: "Submodule pointer" });
      const p = snap.pointer;
      if (snap.state.nested?.initialized === false) {
        card.createEl("p", { text: "This submodule is not checked out on this computer yet." });
        button(card, { text: "Initialize and sync", icon: "download", onClick: () => this.core.store.refresh().then(() => this.initSubmodule(snap)) });
        return;
      }
      if (!p) return;
      const text = p.detached ? "The folder is on a detached commit, not a branch. Commits made here can be lost." : p.pointerStaged ? "The new pointer is staged in the vault repository; your next backup will record it." : p.pointerOutOfDate ? "The folder has moved on since the vault last recorded it. Your next backup will not include the new commits until you update the pointer." : "The vault records the folder’s current commit.";
      card.createEl("p", { text });
      if (p.unpushed) card.createEl("p", { cls: "gsf-warn-text", text: "The current commit is not on the remote yet. Push before updating the pointer, or restoring the vault elsewhere will fail." });
      if (p.detached && svc.submodule) button(card, { text: "Return to the tracked branch", icon: "git-branch", onClick: () => this.actions.attempt(async () => { await svc.submodule!.checkoutTrackedBranch(); await this.core.store.refresh(snap.id); }) });
      if (p.pointerOutOfDate && !p.pointerStaged && svc.submodule) button(card, { text: "Update pointer in the vault", icon: "pin", primary: !p.unpushed, onClick: () => this.updatePointer(snap) });
    } else if (snap.state.kind === "subtree" && snap.subtree && svc.subtree) {
      const card = el.createDiv({ cls: "gsf-card" });
      card.createEl("h4", { text: "Subtree" });
      // The stored address could hold credentials if the settings file was edited by hand, so show the cleaned one.
      card.createEl("p", { text: `Remote ${snap.links?.url ?? "unknown"}, branch ${svc.subtree.record.branch}.` });
      const u = snap.subtree.unpushed;
      card.createEl("p", { text: u === "unknown" ? "Unpushed commits: unknown until the first push or sync." : `Vault commits touching this folder since the last push: ${u}.` });
      if (snap.subtree.remoteMoved === true) card.createEl("p", { text: "The remote has new commits." });
      const r = snap.subtree.readiness;
      if (!r.ok) card.createEl("p", { cls: "gsf-warn-text", text: `Git only pulls a subtree into a clean vault repository, and ${r.underFolder.length + r.outside.length} file(s) have uncommitted changes (for example from a backup in progress). Commit them, then pull.` });
    }
  }

  private async initSubmodule(snap: FolderSnapshot): Promise<void> {
    const svc = this.core.store.services(snap.folder, snap.state);
    await this.actions.attempt(async () => {
      if (!svc.submodule) throw new UserError("Open the vault repository first.");
      await svc.submodule.initSync();
      await this.core.store.refresh(snap.id);
    });
  }

  private async updatePointer(snap: FolderSnapshot): Promise<void> {
    const svc = this.core.store.services(snap.folder, snap.state);
    try {
      await svc.submodule!.updateParentPointer();
      new Notice("Pointer updated in the vault repository.");
    } catch (e) {
      if (e instanceof UnpushedPointerError) new Notice(e.message, 8000);
      else this.actions.fail(e);
    }
    await this.core.store.refresh(snap.id);
  }

  private async abortMerge(snap: FolderSnapshot): Promise<void> {
    const svc = this.core.store.services(snap.folder, snap.state);
    await this.actions.attempt(async () => {
      if (svc.repo) await svc.repo.abortMerge();
      else if (svc.subtree) await svc.subtree.abort();
      await this.core.store.refresh(snap.id);
    });
  }

  private renderIncoming(el: HTMLElement, snap: FolderSnapshot): void {
    const inc = snap.incoming;
    if (!inc || inc.commits.length === 0) return;
    const section = el.createEl("details", { cls: "gsf-section" });
    section.open = true;
    section.createEl("summary", { text: `Incoming: ${inc.commits.length} commit(s) on the remote, ${inc.files.length} file(s) changed${snap.sparse ? " in the included folders" : ""}` });
    const list = section.createEl("ul", { cls: "gsf-commits" });
    for (const c of inc.commits.slice(0, 20)) list.createEl("li", { text: `${c.subject} — ${c.author}` });
    const files = section.createEl("ul", { cls: "gsf-files" });
    const svc = this.core.store.services(snap.folder, snap.state);
    for (const f of inc.files) {
      const key = `in:${f.path}`;
      const li = files.createEl("li");
      const label = f.status === "A" ? "Added" : f.status === "D" ? "Deleted" : "Modified";
      const btn = button(li, { text: `${label}  ${f.path}`, cls: "gsf-file-btn", label: `Show the incoming change to ${f.path}`, onClick: () => this.toggleDiff(key) });
      btn.setAttribute("aria-expanded", String(this.openDiffs.has(key)));
      if (this.openDiffs.has(key) && svc.repo) void svc.repo.incomingDiff(f.path).then((t) => renderDiff(li, t));
    }
  }

  private toggleDiff(key: string): void {
    if (!this.openDiffs.delete(key)) this.openDiffs.add(key);
    this.render();
  }

  private renderChanges(el: HTMLElement, snap: FolderSnapshot): void {
    const st = snap.status!;
    const svc = this.core.store.services(snap.folder, snap.state);
    const repo = svc.repo ?? svc.parentRepo;
    if (!repo) return;
    const unstaged = [...st.unstaged, ...st.untracked];
    const total = st.staged.length + unstaged.length;
    const head = el.createDiv({ cls: "gsf-changes-head" });
    head.createEl("h4", { text: `Changes (${total})` });
    button(head, { text: "Stage all", disabled: unstaged.length === 0, onClick: () => this.actions.attempt(async () => { await repo.stageAll(); await this.core.store.refresh(snap.id); }) });
    button(head, { text: "Unstage all", disabled: st.staged.length === 0, onClick: () => this.actions.attempt(async () => { await repo.unstage(st.staged.map((c) => c.path)); await this.core.store.refresh(snap.id); }) });
    if (total === 0) { el.createEl("p", { cls: "gsf-dim", text: "No changes. Everything here is committed." }); return; }
    const list = el.createEl("ul", { cls: "gsf-changes", attr: { role: "list" } });
    list.addEventListener("keydown", (ev) => this.arrowNav(ev));
    for (const c of st.staged) this.changeRow(list, snap, c, true);
    for (const c of unstaged) this.changeRow(list, snap, c, false);
  }

  /** Up and down arrows move between the change checkboxes. */
  private arrowNav(ev: KeyboardEvent): void {
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    const boxes = Array.from((ev.currentTarget as HTMLElement).querySelectorAll<HTMLInputElement>("input[type=checkbox]"));
    const i = boxes.indexOf(document.activeElement as HTMLInputElement);
    if (i < 0) return;
    ev.preventDefault();
    boxes[Math.max(0, Math.min(boxes.length - 1, i + (ev.key === "ArrowDown" ? 1 : -1)))]?.focus();
  }

  private changeRow(list: HTMLElement, snap: FolderSnapshot, c: StatusChange, staged: boolean): void {
    const svc = this.core.store.services(snap.folder, snap.state);
    const repo = svc.repo ?? svc.parentRepo!;
    const li = list.createEl("li", { cls: "gsf-change" });
    const box = li.createEl("input", { type: "checkbox", attr: { "aria-label": `${staged ? "Unstage" : "Stage"} ${c.path}` } });
    box.checked = staged;
    box.addEventListener("change", () => void this.actions.attempt(async () => { await (box.checked ? repo.stage([c.path]) : repo.unstage([c.path])); await this.core.store.refresh(snap.id); }));
    li.createSpan({ cls: "gsf-change-letter", text: changeLetter(c), attr: { "aria-hidden": "true" } });
    const key = `${staged ? "s" : "w"}:${c.path}`;
    const name = button(li, { text: `${changeLabel(c)}  ${c.path}`, cls: "gsf-file-btn", label: `Show the diff of ${c.path}`, onClick: () => this.toggleDiff(key) });
    name.setAttribute("aria-expanded", String(this.openDiffs.has(key)));
    const note = noteVaultPath({ folderPath: snap.folder.path, fromRepoRoot: !svc.repo, repoOffset: this.core.env.parent.model?.offset }, c);
    if (note) button(li, { icon: "file-text", label: `Open note ${c.path}`, cls: "gsf-note-btn", onClick: () => this.actions.openNote(note) });
    if (!staged) button(li, { icon: "undo-2", label: `Discard changes to ${c.path}`, onClick: () => this.discard(snap, c) });
    if (this.openDiffs.has(key)) {
      const holder = li.createDiv({ cls: "gsf-diff-holder" });
      void repo.diff(c.path, { staged, untracked: c.kind === "untracked" }).then((t) => renderDiff(holder, t), (e) => this.actions.fail(e));
    }
  }

  private async discard(snap: FolderSnapshot, c: StatusChange): Promise<void> {
    if (this.core.host.settings.confirmRisky && !(await confirmDialog(this.app, "Discard changes?", `This permanently discards your changes to ${c.path}. It cannot be undone.`, "Discard", true))) return;
    const svc = this.core.store.services(snap.folder, snap.state);
    await this.actions.attempt(async () => { await (svc.repo ?? svc.parentRepo)!.discard([c]); await this.core.store.refresh(snap.id); });
  }

  private renderCommit(el: HTMLElement, snap: FolderSnapshot): void {
    const st = snap.status!;
    const box = el.createDiv({ cls: "gsf-commit" });
    const area = box.createEl("textarea", { cls: "gsf-commit-text", attr: { rows: "2", "aria-label": "Commit message", placeholder: "Describe what changed" } });
    area.value = this.commitTouched ? this.commitText : this.actions.suggestMessage(snap);
    area.addEventListener("input", () => { this.commitTouched = true; this.commitText = area.value; });
    button(box, {
      text: "Commit", icon: "check", primary: true, disabled: st.staged.length === 0 || !!snap.busy,
      onClick: async () => { if (await this.actions.commit(snap, area.value)) { this.commitTouched = false; this.render(); } },
    });
  }
}
