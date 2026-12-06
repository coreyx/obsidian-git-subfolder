import { Modal, Notice, type App } from "obsidian";
import type { Core } from "../app";
import { runPreflight, type Plan, type PlanContext, type PlanReport, type PreflightResult } from "../core/plan";
import { normalizeVaultPath } from "../core/paths";
import { planFinish, confirmPhraseFor, type FinishOutcome, type FinishSpec } from "../core/plans/finish";
import { gatherSetupFacts, planSetup, type SetupFacts, type SetupSource, type SetupSpec } from "../core/plans/setup";
import { planRepair } from "../core/plans/repair";
import { SPECDEVSHIP_FOLDERS, normalizeSparsePaths } from "../core/sparse";
import type { ManagedFolder, FolderMode } from "../settings";
import { button } from "./components";
import { renderPlan, renderReport } from "./planView";
import type { Actions } from "./actions";

/** One page of a wizard. */
interface Page {
  title: string;
  render(el: HTMLElement): void | Promise<void>;
  /** Whether Next is enabled. */
  ready(): boolean;
  /** Label of the forward button on this page. */
  next?: string;
}

/**
 * Shared frame for the setup and teardown wizards: one question per page, a
 * progress line, and Back and Next, as the design asks (REQ-3.0.5).
 */
abstract class WizardModal extends Modal {
  protected index = 0;
  protected pages: Page[] = [];
  protected report: PlanReport | undefined;
  protected running = false;

  /** @param app Obsidian app. @param core Git services. */
  constructor(app: App, protected readonly core: Core, protected readonly actions: Actions) {
    super(app);
  }

  /** Called when the last page's forward button is pressed. */
  protected abstract finish(): Promise<void>;

  override onOpen(): void {
    this.modalEl.addClass("gsf-wizard");
    void this.draw();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  /** Redraws the current page. */
  protected async draw(): Promise<void> {
    const el = this.contentEl;
    el.empty();
    this.titleEl.setText(this.pages[this.index]?.title ?? "");
    if (this.report) {
      renderReport(el, this.report);
      const nav = el.createDiv({ cls: "gsf-wizard-nav" });
      button(nav, { text: "Close", primary: true, onClick: () => this.close() });
      return;
    }
    const steps = el.createDiv({ cls: "gsf-steps", attr: { "aria-label": `Step ${this.index + 1} of ${this.pages.length}` } });
    this.pages.forEach((p, i) => steps.createSpan({ cls: i === this.index ? "gsf-step-current" : "", text: `${i + 1}. ${p.title}` }));
    const page = this.pages[this.index]!;
    const body = el.createDiv();
    await page.render(body);
    const nav = el.createDiv({ cls: "gsf-wizard-nav" });
    button(nav, { text: "Cancel", disabled: this.running, onClick: () => this.close() });
    if (this.index > 0) button(nav, { text: "Back", disabled: this.running, onClick: () => { this.index--; void this.draw(); } });
    const last = this.index === this.pages.length - 1;
    button(nav, {
      text: page.next ?? (last ? "Finish" : "Next"), primary: true, disabled: !page.ready() || this.running,
      onClick: async () => { if (last) await this.finish(); else { this.index++; await this.draw(); } },
    });
  }

  /** A radio list. `disabledWhy` explains an unavailable choice instead of hiding it. */
  protected radios<T extends string>(el: HTMLElement, name: string, choices: Array<{ value: T; title: string; note: string; disabledWhy?: string }>, current: T | undefined, onPick: (v: T) => void): void {
    for (const c of choices) {
      const label = el.createEl("label", { cls: ["gsf-choice", ...(current === c.value ? ["is-selected"] : [])] });
      const input = label.createEl("input", { type: "radio", attr: { name } });
      input.checked = current === c.value;
      input.disabled = !!c.disabledWhy;
      input.addEventListener("change", () => { onPick(c.value); void this.draw(); });
      label.createSpan({ cls: "gsf-choice-title", text: c.title });
      label.createSpan({ cls: "gsf-choice-note", text: c.disabledWhy ?? c.note });
    }
  }

  /** A labelled text field. */
  protected field(el: HTMLElement, label: string, value: string, onInput: (v: string) => void, placeholder = "", hint = ""): HTMLInputElement {
    const row = el.createDiv({ cls: "setting-item" });
    const info = row.createDiv({ cls: "setting-item-info" });
    info.createDiv({ cls: "setting-item-name", text: label });
    if (hint) info.createDiv({ cls: "setting-item-description", text: hint });
    const input = row.createDiv({ cls: "setting-item-control" }).createEl("input", { type: "text", attr: { placeholder, "aria-label": label } });
    input.value = value;
    input.addEventListener("input", () => { onInput(input.value); this.refreshNext(); });
    return input;
  }

  /** A labelled checkbox. */
  protected check(el: HTMLElement, label: string, note: string, value: boolean, onChange: (v: boolean) => void): void {
    const row = el.createEl("label", { cls: "gsf-choice" });
    const box = row.createEl("input", { type: "checkbox" });
    box.checked = value;
    box.addEventListener("change", () => { onChange(box.checked); this.refreshNext(); });
    row.createSpan({ cls: "gsf-choice-title", text: label });
    if (note) row.createSpan({ cls: "gsf-choice-note", text: note });
  }

  /** Enables or disables the forward button after a field changes, without redrawing the page. */
  protected refreshNext(): void {
    const next = this.contentEl.querySelector<HTMLButtonElement>(".gsf-wizard-nav .mod-cta");
    if (next) next.disabled = !this.pages[this.index]!.ready() || this.running;
  }

  /** Runs a plan with live progress, then shows the report. */
  protected async execute(plan: Plan, ctx: PlanContext): Promise<void> {
    this.running = true;
    const el = this.contentEl;
    el.empty();
    const list = el.createEl("ul");
    const rows = new Map<string, HTMLElement>();
    for (const s of plan.steps) rows.set(s.id, list.createEl("li", { text: `Waiting: ${s.title}` }));
    this.report = await this.core.runPlan(plan, ctx, {
      confirm: async () => true,
      onStep: (s, status) => rows.get(s.id)?.setText(`${status === "running" ? "Working on" : status === "done" ? "Done" : "Failed"}: ${s.title}`),
    });
    this.running = false;
    await this.draw();
  }
}

/** The guided setup. */
export class SetupWizard extends WizardModal {
  private spec: Partial<SetupSpec> & { path: string } = { path: "" };
  private facts?: SetupFacts;
  private plan?: Plan;
  private preflight: PreflightResult[] = [];
  private ctx?: PlanContext;
  /** What the user typed into the folders-and-files box, kept while the page redraws. */
  private sparseText = "";
  private sparseProblems: string[] = [];

  /** @param initialPath Folder to start with, e.g. from the file explorer. */
  constructor(app: App, core: Core, actions: Actions, initialPath = "") {
    super(app, core, actions);
    this.spec.path = initialPath;
    this.pages = [this.folderPage(), this.goalPage(), this.sourcePage(), this.detailsPage(), this.reviewPage()];
  }

  private isNoParent(): boolean { return this.core.env.parent.kind === "none"; }

  private folderPage(): Page {
    return {
      title: "Folder",
      ready: () => !!normalizeVaultPath(this.spec.path) && !this.core.registry.containing(normalizeVaultPath(this.spec.path)!),
      render: (el) => {
        el.createEl("p", { text: "Which folder of your vault should be its own repository? Pick one, or type a path for a folder that does not exist yet." });
        const candidates = this.actions.candidateFolders();
        if (candidates.length) {
          const sel = el.createEl("select", { cls: "dropdown", attr: { "aria-label": "Existing folders" } });
          sel.createEl("option", { text: "Choose a folder…", value: "" });
          for (const c of candidates) { const o = sel.createEl("option", { text: c, value: c }); if (c === this.spec.path) o.selected = true; }
          sel.addEventListener("change", () => { this.spec.path = sel.value; void this.draw(); });
        }
        this.field(el, "Folder path in the vault", this.spec.path, (v) => { this.spec.path = v; }, "Agent");
        if (this.spec.path && this.core.registry.containing(normalizeVaultPath(this.spec.path) ?? "")) el.createEl("p", { cls: "gsf-warn-text", text: "This folder is already managed." });
      },
    };
  }

  private goalPage(): Page {
    return {
      title: "Goal",
      ready: () => !!this.spec.mode,
      render: (el) => {
        el.createEl("p", { text: "How should the vault’s own Git repository (the one your backups use) treat this folder?" });
        const parentless = this.isNoParent();
        this.radios<FolderMode>(el, "mode", [
          { value: "independent", title: "Keep it separate (recommended)", note: "The folder has its own history and remote. Your vault’s backups ignore it, so the agent’s commits never appear in your backup history." },
          { value: "submodule", title: "Submodule", note: parentless ? "Needs a vault repository; you can create one in the next steps." : "Your vault records which commit of the folder it was at, but not the files. Restoring your vault elsewhere needs the folder’s remote." },
          { value: "subtree", title: "Subtree", note: "The folder’s files live inside your vault’s history, and you can pull from and push to the remote when you choose.", disabledWhy: this.core.env.subtree ? undefined : "This Git installation has no subtree command." },
        ], this.spec.mode, (v) => { this.spec.mode = v; });
      },
    };
  }

  private sourcePage(): Page {
    return {
      title: "Source",
      ready: () => !!this.spec.source,
      render: async (el) => {
        this.ctx = this.core.planContext();
        this.facts = await gatherSetupFacts(this.ctx, { ...(this.spec as SetupSpec), source: this.spec.source ?? "new" });
        const f = this.facts;
        if (!this.spec.source) this.spec.source = f.gitlink || (f.trackedInParent && this.spec.mode === "subtree") ? "adopt" : f.hasNestedRepo ? "existing" : f.folderExists && !f.folderEmpty ? "new" : "url";
        el.createEl("p", { text: "Where does the folder’s repository come from?" });
        this.radios<SetupSource>(el, "source", [
          { value: "new", title: "Start a new repository here", note: "Uses the files already in the folder." },
          { value: "existing", title: "The folder already is a repository", note: "Keeps its history and remote.", disabledWhy: f.hasNestedRepo ? undefined : "There is no repository in this folder." },
          { value: "url", title: "Clone from a remote address", note: "Downloads an existing repository, for example one an agent already pushes to." },
          { value: "adopt", title: "Already set up in my vault", note: "Only start managing it here. Nothing in the vault repository changes.", disabledWhy: f.gitlink || (f.trackedInParent && this.spec.mode === "subtree") ? undefined : this.spec.mode === "independent" ? "Choose submodule or subtree on the previous step to adopt a folder." : "The vault repository does not track this folder." },
        ], this.spec.source, (v) => { this.spec.source = v; });
      },
    };
  }

  private detailsPage(): Page {
    const needsUrl = (): boolean => this.spec.source === "adopt" ? this.spec.mode === "subtree" : this.spec.mode !== "independent" || this.spec.source === "url";
    return {
      title: "Details",
      ready: () => (!needsUrl() || (this.spec.url ?? "").trim() !== "" || (this.spec.source === "existing" && !!this.facts?.originUrl))
        && (!this.spec.sparse || (this.sparseProblems.length === 0 && (this.spec.sparse.paths.length > 0 || this.spec.sparse.specdevship))),
      render: (el) => {
        const s = this.spec;
        const f = this.facts;
        this.field(el, "Remote address", s.url ?? f?.originUrl ?? "", (v) => { s.url = v.trim() || undefined; }, "git@github.com:you/agent.git", needsUrl() ? "Required." : "Optional. You can add one later.");
        if (s.mode === "subtree" || s.source === "url") this.field(el, "Branch", s.branch ?? f?.defaultBranch ?? "main", (v) => { s.branch = v.trim() || undefined; });
        if (s.mode === "subtree") this.check(el, "Squash the remote’s history", "Adds one commit per pull instead of every remote commit. Recommended for agent work.", s.squash !== false, (v) => { s.squash = v; });
        if (s.source === "new" && s.mode === "independent") this.check(el, "Make a first commit of the files already here", "Inside the folder’s own repository only.", !!s.initialCommit, (v) => { s.initialCommit = v; });
        if (s.mode === "submodule" && s.source === "new") this.check(el, "Publish the first commit to the remote", "Needed before anyone else can fetch the submodule.", !!s.pushFirst, (v) => { s.pushFirst = v; });
        if (s.mode === "submodule") this.check(el, "Also commit the submodule in the vault repository", "Off by default: your backup tool (for example obsidian-git) will record it on its next run.", !!s.commitParent, (v) => { s.commitParent = v; });
        if (this.isNoParent()) this.check(el, "Create a Git repository for the vault", "The vault has none yet. This only runs git init; nothing is added or committed.", !!s.initParent, (v) => { s.initParent = v; });
        if (f?.trackedInParent && s.mode === "independent") this.check(el, "Stop the vault repository tracking this folder", "The vault already tracks these files. This removes them from its index only. Your files stay.", !!s.removeFromIndex, (v) => { s.removeFromIndex = v; });
        if (s.mode === "independent" && s.source === "url") this.sparseOptions(el);
        if (s.mode === "independent") this.check(el, "Use .gitignore instead of the private exclude file", "The default, .git/info/exclude, stays on this computer. .gitignore is shared with everyone who clones the vault.", s.excludeFile === "gitignore", (v) => { s.excludeFile = v ? "gitignore" : "info-exclude"; });
      },
    };
  }

  /** The "only part of the repository" choice, with its folders box shown when it is on. */
  private sparseOptions(el: HTMLElement): void {
    const s = this.spec;
    this.check(el, "Include only part of the repository", "Downloads the history but writes only the folders and files you name into your vault, for example just docs.", !!s.sparse, (v) => {
      s.sparse = v ? { paths: normalizeSparsePaths(this.sparseText).paths, partial: true, specdevship: true } : undefined;
      void this.draw();
    });
    const sparse = s.sparse;
    if (!sparse) return;
    const row = el.createDiv({ cls: "setting-item" });
    const info = row.createDiv({ cls: "setting-item-info" });
    info.createDiv({ cls: "setting-item-name", text: "Folders and files to include" });
    info.createDiv({ cls: "setting-item-description", text: "One per line, such as docs, README.md, CHANGELOG.md or RELEASE_NOTES.md. They keep their place: docs will be at <folder>/docs." });
    const box = row.createDiv({ cls: "setting-item-control" }).createEl("textarea", { attr: { rows: "4", placeholder: "docs", "aria-label": "Folders and files to include" } });
    box.value = this.sparseText;
    const problems = el.createDiv({ cls: "gsf-dim" });
    const show = (): void => { problems.setText(this.sparseProblems.join(" ")); };
    box.addEventListener("input", () => {
      this.sparseText = box.value;
      const parsed = normalizeSparsePaths(box.value);
      sparse.paths = parsed.paths;
      this.sparseProblems = parsed.problems;
      show();
      this.refreshNext();
    });
    show();
    this.check(el, `Also include the SpecDevShip folders (${SPECDEVSHIP_FOLDERS.join(", ")})`, "Whichever of them the repository has now or gets later.", sparse.specdevship, (v) => { sparse.specdevship = v; });
    this.check(el, "Skip downloading the contents of other files", "Saves time and space on a large repository. If the server cannot do this, a normal download is used.", sparse.partial, (v) => { sparse.partial = v; });
  }

  private reviewPage(): Page {
    return {
      title: "Review",
      next: "Set up",
      ready: () => !!this.plan && !this.preflight.some((p) => p.blocking && !p.ok),
      render: async (el) => {
        this.ctx = this.core.planContext();
        const spec = this.spec as SetupSpec;
        this.facts = await gatherSetupFacts(this.ctx, spec);
        this.plan = planSetup(spec, this.facts, this.ctx);
        this.preflight = await runPreflight(this.plan, this.ctx);
        renderPlan(el, this.plan, this.preflight);
        this.refreshNext();
      },
    };
  }

  protected override async finish(): Promise<void> {
    if (!this.plan) return;
    const ctx = this.core.planContext();
    await this.execute(this.plan, ctx);
  }
}

/** The guided teardown. */
export class FinishWizard extends WizardModal {
  private outcome: FinishOutcome | undefined;
  private spec: Partial<FinishSpec> = {};
  private typed = "";
  private plan?: Plan;
  private preflight: PreflightResult[] = [];

  /** @param folder The folder being finished. */
  constructor(app: App, core: Core, actions: Actions, private readonly folder: ManagedFolder) {
    super(app, core, actions);
    this.spec = { archive: true };
    this.pages = [this.outcomePage(), this.reviewPage()];
  }

  private outcomePage(): Page {
    const f = this.folder;
    return {
      title: "Outcome",
      ready: () => !!this.outcome,
      render: (el) => {
        el.createEl("p", { text: `What should happen to ${f.path}?` });
        this.radios<FinishOutcome>(el, "outcome", [
          { value: "keep", title: "Finish and keep the files", note: "The folder becomes ordinary files in your vault with no repository of its own. Your next backup (for example obsidian-git’s) will record the files, including the agent’s work, in your vault’s history." },
          { value: "remove", title: "Finish and remove the folder", note: "Deletes the folder from the vault and every trace of it in the vault repository. A copy is saved outside the vault first." },
          ...(f.mode === "independent" ? [] : [{ value: "independent" as const, title: "Keep the files and keep its own repository, excluded from the vault", note: "The files stay and become an independent repository, so your backups ignore it." }]),
          { value: "stop", title: "Stop managing only", note: "Forgets the folder in this plugin. No files or Git data change." },
        ], this.outcome, (v) => { this.outcome = v; });
      },
    };
  }

  private reviewPage(): Page {
    const f = this.folder;
    return {
      title: "Review",
      next: "Run",
      ready: () => !!this.plan && !this.preflight.some((p) => p.blocking && !p.ok) && (!this.plan.requiresTypedConfirm || this.typed === confirmPhraseFor(f)),
      render: async (el) => {
        const ctx = this.core.planContext();
        const spec: FinishSpec = { ...this.spec, folder: f, outcome: this.outcome! };
        this.plan = planFinish(spec, ctx);
        this.preflight = await runPreflight(this.plan, ctx);
        renderPlan(el, this.plan, this.preflight);
        if (this.outcome !== "stop") {
          this.check(el, "Save a copy outside the vault first", "Strongly recommended; the copy includes the folder’s repository.", this.spec.archive !== false, (v) => { this.spec.archive = v; void this.draw(); });
          if (f.mode !== "subtree") this.check(el, "Push unpushed commits to the remote first", "", !!this.spec.pushFirst, (v) => { this.spec.pushFirst = v; void this.draw(); });
          if (f.mode === "submodule" && this.outcome !== "independent") this.check(el, "Also commit the removal in the vault repository", "Off by default; your backup tool will record it.", !!this.spec.commitParent, (v) => { this.spec.commitParent = v; void this.draw(); });
        }
        if (this.plan.requiresTypedConfirm) {
          el.createEl("p", { cls: "gsf-warn-text", text: `This deletes the folder. Type ${confirmPhraseFor(f)} to confirm.` });
          this.field(el, "Type the folder name", this.typed, (v) => { this.typed = v; }, confirmPhraseFor(f));
        }
        this.refreshNext();
      },
    };
  }

  protected override async finish(): Promise<void> {
    if (!this.plan) return;
    await this.execute(this.plan, this.core.planContext());
  }
}

/** The one-click repair, as a plan review. */
export class RepairModal extends WizardModal {
  private plan?: Plan;
  private preflight: PreflightResult[] = [];

  /** @param path Vault-relative path of the folder. @param id Registry id when already listed. */
  constructor(app: App, core: Core, actions: Actions, private readonly path: string, private readonly id?: string) {
    super(app, core, actions);
    this.pages = [{
      title: "Make independent", next: "Fix it",
      ready: () => !!this.plan && !this.preflight.some((p) => p.blocking && !p.ok),
      render: async (el) => {
        const ctx = this.core.planContext();
        this.plan = await planRepair(ctx, { path: this.path, existing: this.id ? this.core.registry.get(this.id) : undefined });
        this.preflight = await runPreflight(this.plan, ctx);
        renderPlan(el, this.plan, this.preflight);
        this.refreshNext();
      },
    }];
  }

  protected override async finish(): Promise<void> {
    if (!this.plan) return;
    await this.execute(this.plan, this.core.planContext());
    new Notice("Done. Your vault repository now leaves this folder alone.");
  }
}
