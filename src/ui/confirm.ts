import { Modal, type App } from "obsidian";

/**
 * Asks a yes/no question in a modal and resolves with the answer. Closing the
 * dialog any other way counts as "no", so a stray click never confirms a risky action.
 */
export function confirmDialog(app: App, title: string, body: string, confirmText = "Continue", danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    class ConfirmModal extends Modal {
      private answered = false;
      override onOpen(): void {
        this.titleEl.setText(title);
        this.contentEl.createEl("p", { text: body });
        const row = this.contentEl.createDiv({ cls: "modal-button-container" });
        const ok = row.createEl("button", { text: confirmText, cls: danger ? "mod-warning" : "mod-cta" });
        ok.addEventListener("click", () => { this.answered = true; resolve(true); this.close(); });
        const cancel = row.createEl("button", { text: "Cancel" });
        cancel.addEventListener("click", () => this.close());
        cancel.focus();
      }
      override onClose(): void {
        this.contentEl.empty();
        if (!this.answered) resolve(false);
      }
    }
    new ConfirmModal(app).open();
  });
}
