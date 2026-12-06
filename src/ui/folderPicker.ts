import { FuzzySuggestModal, type App } from "obsidian";

/** Lets the user choose one of a fixed list of vault folders by typing part of its name. */
export class FolderPicker extends FuzzySuggestModal<string> {
  /** @param folders Candidate vault-relative paths. @param onPick Called with the choice. */
  constructor(app: App, private readonly folders: string[], private readonly onPick: (path: string) => void) {
    super(app);
    this.setPlaceholder("Choose a folder");
  }
  override getItems(): string[] { return this.folders; }
  override getItemText(item: string): string { return item; }
  override onChooseItem(item: string): void { this.onPick(item); }
}
