import { Modal, type App } from "obsidian";
import type { Rewrite } from "../core/linkReport";

/**
 * Shows every link change before anything is written: old text, new text, one
 * checkbox each, all ticked. Nothing is edited until "Apply" is pressed, and
 * closing the window any other way changes nothing.
 */
export class LinkFixModal extends Modal {
  private readonly chosen: Set<Rewrite>;

  /** @param rewrites The planned changes. @param onApply Called with the ones left ticked. */
  constructor(app: App, private readonly rewrites: readonly Rewrite[], private readonly onApply: (chosen: Rewrite[]) => Promise<void>) {
    super(app);
    this.chosen = new Set(rewrites);
  }

  override onOpen(): void {
    this.titleEl.setText("Fix links");
    this.contentEl.addClass("gsf-linkfix");
    this.contentEl.createEl("p", { text: "These notes will be changed so their links point at the files' new places. Untick any you want to leave. The last fix can be undone." });
    const bySource = new Map<string, Rewrite[]>();
    for (const r of this.rewrites) bySource.set(r.source, [...(bySource.get(r.source) ?? []), r]);
    const box = this.contentEl.createDiv({ cls: "gsf-linkfix-list" });
    for (const [source, list] of bySource) {
      box.createEl("h4", { text: source });
      for (const r of list) {
        const row = box.createEl("label", { cls: "gsf-linkfix-row" });
        const check = row.createEl("input", { type: "checkbox", attr: { "aria-label": `Change ${r.original} in ${source}` } });
        check.checked = true;
        check.addEventListener("change", () => { if (check.checked) this.chosen.add(r); else this.chosen.delete(r); apply.disabled = this.chosen.size === 0; apply.setText(`Apply ${this.chosen.size}`); });
        const text = row.createDiv();
        text.createEl("code", { text: r.original });
        text.createSpan({ text: " becomes " });
        text.createEl("code", { text: r.replacement });
      }
    }
    const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
    const apply = buttons.createEl("button", { text: `Apply ${this.chosen.size}`, cls: "mod-cta" });
    apply.addEventListener("click", async () => {
      apply.disabled = true;
      const picked = this.rewrites.filter((r) => this.chosen.has(r));
      this.close();
      await this.onApply(picked);
    });
    buttons.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
