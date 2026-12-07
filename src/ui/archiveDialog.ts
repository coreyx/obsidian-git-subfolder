import { Modal, type App } from "obsidian";
import type { ArchiveCheck } from "../core/archiveProject";

/**
 * Asks how to put a folder away. It shows what removing the files from the vault
 * would need first (nothing uncommitted or unpushed, a remote that answers), and only
 * offers removal when that is all in order.
 */
export class ArchiveModal extends Modal {
  /**
   * @param path The folder's vault path, for the title.
   * @param check Resolves with what may be done; the dialog waits for it.
   * @param onChoose Called with `true` to remove the files, `false` to keep them.
   */
  constructor(app: App, private readonly path: string, private readonly check: Promise<ArchiveCheck>, private readonly onChoose: (remove: boolean) => Promise<void>) {
    super(app);
  }

  override onOpen(): void {
    this.titleEl.setText(`Archive ${this.path}`);
    const body = this.contentEl;
    body.createEl("p", { text: "The plugin stops reading, fetching and syncing this folder, and it moves to the Archived list, where its remote links stay one click away." });
    const status = body.createDiv({ cls: "gsf-dim", text: "Checking whether the files can be removed safely…" });
    const form = body.createDiv();
    const buttons = body.createDiv({ cls: "modal-button-container" });
    const go = buttons.createEl("button", { text: "Archive", cls: "mod-cta" });
    go.disabled = true;
    buttons.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    void this.check.then((c) => {
      status.remove();
      const keep = this.choice(form, "keep", "Keep the files here", "They stay in this folder and in your vault's search, but nothing manages them.", true);
      const remove = this.choice(form, "remove", "Remove from the vault", "A copy goes to the backup folder first. Your vault then holds only a note with links to the remote. Restore clones it again.", false, !c.canRemove);
      if (!c.canRemove) {
        const list = form.createEl("ul", { cls: "gsf-dim" });
        for (const p of c.problems) list.createEl("li", { text: p });
      }
      go.disabled = false;
      go.addEventListener("click", async () => {
        const wantRemove = remove.checked && !keep.checked;
        this.close();
        await this.onChoose(wantRemove);
      });
    });
  }

  /** One radio choice with a title and a note. */
  private choice(parent: HTMLElement, value: string, title: string, note: string, checked: boolean, disabled = false): HTMLInputElement {
    const label = parent.createEl("label", { cls: "gsf-choice" });
    const input = label.createEl("input", { type: "radio", attr: { name: "gsf-archive", value } });
    input.checked = checked;
    input.disabled = disabled;
    label.createSpan({ cls: "gsf-choice-title", text: title });
    label.createSpan({ cls: "gsf-choice-note", text: note });
    return input;
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
