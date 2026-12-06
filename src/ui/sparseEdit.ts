import { Modal, type App } from "obsidian";
import { SPECDEVSHIP_FOLDERS, normalizeSparsePaths } from "../core/sparse";

/**
 * Edits which folders and files a partial folder includes. The text box holds one
 * entry per line; nothing changes until Apply, and closing the window changes nothing.
 */
export class SparseEditModal extends Modal {
  private text: string;
  private specdevship: boolean;

  /**
   * @param entries The entries now included (without the SpecDevShip folders).
   * @param specdevship Whether the SpecDevShip folders are included now.
   * @param onApply Called with the cleaned entries and the SpecDevShip choice.
   */
  constructor(app: App, entries: readonly string[], specdevship: boolean, private readonly onApply: (paths: string[], specdevship: boolean) => Promise<void>) {
    super(app);
    this.text = entries.join("\n");
    this.specdevship = specdevship;
  }

  override onOpen(): void {
    this.titleEl.setText("Included folders and files");
    this.contentEl.createEl("p", { text: "One folder or file per line, such as docs, README.md or CHANGELOG.md. Files outside this list are not written to your vault. Adding one downloads it; removing one hides it from the vault (commit or discard changes in it first)." });
    const box = this.contentEl.createEl("textarea", { attr: { rows: "6", "aria-label": "Included folders and files" } });
    box.value = this.text;
    box.setCssStyles({ width: "100%" });
    const problems = this.contentEl.createDiv({ cls: "gsf-dim" });
    const label = this.contentEl.createEl("label", { cls: "gsf-choice" });
    const check = label.createEl("input", { type: "checkbox" });
    check.checked = this.specdevship;
    label.createSpan({ cls: "gsf-choice-title", text: `Also include the SpecDevShip folders (${SPECDEVSHIP_FOLDERS.join(", ")})` });
    const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
    const apply = buttons.createEl("button", { text: "Apply", cls: "mod-cta" });
    const refresh = (): void => {
      const parsed = normalizeSparsePaths(box.value);
      problems.setText(parsed.problems.join(" "));
      apply.disabled = parsed.problems.length > 0 || (parsed.paths.length === 0 && !check.checked);
    };
    box.addEventListener("input", refresh);
    check.addEventListener("change", refresh);
    apply.addEventListener("click", async () => {
      const paths = normalizeSparsePaths(box.value).paths;
      const sds = check.checked;
      this.close();
      await this.onApply(paths, sds);
    });
    buttons.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    refresh();
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
