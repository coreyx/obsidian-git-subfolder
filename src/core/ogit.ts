import { resolve } from "node:path";
import type { FolderKind } from "./classify";

/**
 * Read-only awareness of the obsidian-git community plugin. This plugin never
 * imports it, calls it, or writes its files (REQ-10.0.1); it only notices that
 * it exists and reads three of its saved settings to give accurate guidance.
 */

/** What the probe needs from Obsidian, so it can be tested without the app. */
export interface OgitHost {
  /** True when the plugin with this id is enabled. */
  isPluginEnabled(id: string): boolean;
  /** Reads a vault-adapter file (config-folder relative); `null` when missing or unreadable. */
  readConfigFile(path: string): Promise<string | null>;
}

/** The settings of obsidian-git that matter here. Each is `undefined` when unknown. */
export interface OgitSettings {
  updateSubmodules?: boolean;
  basePath?: string;
  gitDir?: string;
}

/** Result of probing for obsidian-git. */
export interface OgitProbe {
  enabled: boolean;
  /** Saved settings, or `undefined` when the file could not be read or parsed. */
  settings?: OgitSettings;
}

/** A note for the user. */
export interface OgitNotice {
  code: "submodule-pointer" | "subtree-files" | "update-submodules" | "submodule-pull" | "different-repo";
  severity: "info" | "warning";
  message: string;
}

/** Plugin id of obsidian-git. */
export const OGIT_ID = "obsidian-git";

/**
 * Looks for obsidian-git and reads its saved settings.
 * Any failure means "unknown", never an error (design D14).
 */
export async function probeObsidianGit(host: OgitHost): Promise<OgitProbe> {
  let enabled = false;
  try {
    enabled = host.isPluginEnabled(OGIT_ID);
  } catch {
    return { enabled: false };
  }
  if (!enabled) return { enabled: false };
  let raw: string | null = null;
  try {
    raw = await host.readConfigFile(`plugins/${OGIT_ID}/data.json`);
  } catch {
    raw = null;
  }
  if (raw === null) return { enabled };
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null || Array.isArray(data)) return { enabled };
    const d = data as Record<string, unknown>;
    return {
      enabled,
      settings: {
        updateSubmodules: typeof d.updateSubmodules === "boolean" ? d.updateSubmodules : undefined,
        basePath: typeof d.basePath === "string" ? d.basePath : undefined,
        gitDir: typeof d.gitDir === "string" ? d.gitDir : undefined,
      },
    };
  } catch {
    return { enabled };
  }
}

/** What the notices need to know about the vault and its folders. */
export interface NoticeContext {
  /** Kinds of the managed folders. */
  kinds: readonly FolderKind[];
  vaultAbs: string;
  /** Top-level folder of the repository this plugin uses, if any. */
  repoRoot?: string;
}

/**
 * Builds the guidance notices (REQ-10.0.3, 10.0.4, 10.0.7 to 10.0.9). Returns
 * nothing when obsidian-git is absent or disabled.
 *
 * Note on 10.0.7: obsidian-git's "update submodules" option walks registered
 * submodules (`git submodule foreach`). An independent folder is not one, so
 * only submodules are warned about.
 */
export function ogitNotices(probe: OgitProbe, ctx: NoticeContext): OgitNotice[] {
  if (!probe.enabled) return [];
  const notices: OgitNotice[] = [];
  if (ctx.kinds.includes("submodule")) {
    notices.push({
      code: "submodule-pointer",
      severity: "info",
      message: "obsidian-git records only the submodule pointer in your vault history. Commits inside the folder are made here.",
    });
    notices.push({
      code: "submodule-pull",
      severity: "info",
      message: "When obsidian-git pulls your vault, the recorded pointer moves but the submodule's files do not follow. Use Initialize / sync or Update from remote here.",
    });
  }
  if (ctx.kinds.includes("subtree")) {
    notices.push({
      code: "subtree-files",
      severity: "info",
      message: "obsidian-git will commit this folder's files with the rest of your vault. That is expected for a subtree.",
    });
  }
  if (probe.settings?.updateSubmodules === true && ctx.kinds.includes("submodule")) {
    notices.push({
      code: "update-submodules",
      severity: "warning",
      message: "obsidian-git's “update submodules” option is on. On every backup it will add, commit (with its own message) and push inside your submodules. Turn it off in obsidian-git's settings to keep commits under your control.",
    });
  }
  const s = probe.settings;
  if (s) {
    const customDir = !!s.gitDir;
    const customBase = !!s.basePath && !!ctx.repoRoot && resolve(ctx.vaultAbs, s.basePath) !== resolve(ctx.repoRoot);
    if (customDir || customBase) {
      notices.push({
        code: "different-repo",
        severity: "warning",
        message: "obsidian-git is set to use a custom repository location, so it may be backing up a different repository than the one this plugin detected.",
      });
    }
  }
  return notices;
}
