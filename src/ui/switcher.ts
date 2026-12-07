import { FuzzySuggestModal, type App, type FuzzyMatch } from "obsidian";
import { attentionOf, byAttention } from "../core/attention";
import type { FolderSnapshot } from "../core/store";

/**
 * Quick switcher for many folders: type part of a path, see each folder's state
 * beside it, and the folders that need attention come first.
 */
export class FolderSwitcher extends FuzzySuggestModal<FolderSnapshot> {
  /** @param snapshots Every folder shown. @param onPick Called with the chosen folder. */
  constructor(app: App, private readonly snapshots: readonly FolderSnapshot[], private readonly onPick: (snap: FolderSnapshot) => void) {
    super(app);
    this.setPlaceholder("Switch to a folder");
  }
  override getItems(): FolderSnapshot[] { return byAttention(this.snapshots); }
  override getItemText(item: FolderSnapshot): string { return item.folder.path; }
  override renderSuggestion(match: FuzzyMatch<FolderSnapshot>, el: HTMLElement): void {
    const a = attentionOf(match.item);
    el.addClass("gsf-switcher-item");
    el.createSpan({ cls: `gsf-attn gsf-attn-${a.level}`, text: a.marker });
    el.createSpan({ cls: "gsf-switcher-path", text: ` ${match.item.folder.path}` });
    el.createSpan({ cls: "gsf-switcher-note", text: `  ${a.text}` });
  }
  override onChooseItem(item: FolderSnapshot): void { this.onPick(item); }
}
