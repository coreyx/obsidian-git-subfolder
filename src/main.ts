import { Plugin } from "obsidian";

/**
 * Entry point of the Git Subfolder plugin. Wires the Git layer, core services
 * and UI together; each is added by later tasks. Kept thin on purpose so that
 * loading and unloading stay cheap and side-effect free.
 */
export default class GitSubfolderPlugin extends Plugin {
  /** Called by Obsidian when the plugin is enabled. */
  override async onload(): Promise<void> {
    // Registrations are added as features land.
  }

  /** Called by Obsidian when the plugin is disabled; must release everything it started. */
  override onunload(): void {
    // Timers, views and child processes are cleaned up here as they are added.
  }
}
