/**
 * Persisted plugin settings and the managed-folder registry data. Only what
 * Git cannot tell us is stored: which folders the user chose, and the subtree
 * remote details `git subtree` does not remember (design: Data model).
 */

/** How a folder relates to the vault repository. */
export type FolderMode = "independent" | "submodule" | "subtree";

/** Subtree details Git does not keep. The remote never contains credentials. */
export interface SubtreeRecord {
  remote: string;
  branch: string;
  /** Squash the remote's history into one commit per pull (default). */
  squash: boolean;
  /** Remote commit seen after the last pull or push; lets the UI say "the remote has moved". */
  lastRemoteSha?: string;
  /** Vault repository HEAD when this folder was last pushed; unpushed work is counted from here. */
  lastPushedHead?: string;
}

/** The single line this plugin added to an exclude file, so it can be removed exactly. */
export interface ExcludeRecord {
  file: "info-exclude" | "gitignore";
  line: string;
}

/** A folder the user chose to manage. */
export interface ManagedFolder {
  /** Stable identity that survives renames. */
  id: string;
  /** Vault-relative path with forward slashes. */
  path: string;
  /** A hint for a folder that is momentarily unclassifiable; the shown mode comes from Git. */
  mode: FolderMode;
  subtree?: SubtreeRecord;
  exclude?: ExcludeRecord;
}

/** How a pull is performed. Rebase is deliberately not offered (design D10). */
export type PullStrategy = "merge" | "ff-only";

/** All persisted settings. */
export interface PluginSettings {
  schemaVersion: number;
  /** Path to the git executable; empty means find it. */
  gitPath: string;
  /** Seconds between background status refreshes (0 disables the timer). */
  refreshSeconds: number;
  /** Commit message template; `{{date}}`, `{{count}}` and `{{folder}}` are replaced. */
  commitTemplate: string;
  pullStrategy: PullStrategy;
  /** Ask before discarding changes and other risky actions. */
  confirmRisky: boolean;
  statusBar: boolean;
  /** Where archives and backups go; empty means the default location outside the vault. */
  backupDir: string;
  /** Minutes between read-only fetches (0 disables). */
  autoFetchMinutes: number;
  notifyOnIncoming: boolean;
  /** Pull automatically after a fetch when the folder is clean and the pull fast-forwards. */
  autoPullWhenSafe: boolean;
  /** After syncing a submodule, update the parent pointer automatically. */
  autoUpdatePointer: boolean;
  folders: ManagedFolder[];
}

/** Current settings schema; bump when stored data changes shape. */
export const SCHEMA_VERSION = 1;

/** Defaults for a fresh install. */
export const DEFAULT_SETTINGS: PluginSettings = {
  schemaVersion: SCHEMA_VERSION,
  gitPath: "",
  refreshSeconds: 60,
  commitTemplate: "update {{folder}} ({{count}} files) {{date}}",
  pullStrategy: "merge",
  confirmRisky: true,
  statusBar: false,
  backupDir: "",
  autoFetchMinutes: 5,
  notifyOnIncoming: true,
  autoPullWhenSafe: false,
  autoUpdatePointer: false,
  folders: [],
};

/** True for a plain object. */
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Keeps a value only when it has the expected type, else falls back. */
function pick<T>(value: unknown, fallback: T, ok: (v: unknown) => boolean): T {
  return ok(value) ? (value as T) : fallback;
}

/** Validates one stored folder; returns `null` for anything malformed. */
function normalizeFolder(raw: unknown): ManagedFolder | null {
  if (!isObject(raw) || typeof raw.id !== "string" || typeof raw.path !== "string") return null;
  const mode = raw.mode === "submodule" || raw.mode === "subtree" ? raw.mode : "independent";
  const folder: ManagedFolder = { id: raw.id, path: raw.path, mode };
  if (isObject(raw.subtree) && typeof raw.subtree.remote === "string" && typeof raw.subtree.branch === "string") {
    folder.subtree = { remote: raw.subtree.remote, branch: raw.subtree.branch, squash: raw.subtree.squash !== false };
    if (typeof raw.subtree.lastRemoteSha === "string") folder.subtree.lastRemoteSha = raw.subtree.lastRemoteSha;
    if (typeof raw.subtree.lastPushedHead === "string") folder.subtree.lastPushedHead = raw.subtree.lastPushedHead;
  }
  if (isObject(raw.exclude) && typeof raw.exclude.line === "string") {
    folder.exclude = { file: raw.exclude.file === "gitignore" ? "gitignore" : "info-exclude", line: raw.exclude.line };
  }
  return folder;
}

/**
 * Turns whatever `loadData()` returned into valid settings. Unknown or
 * malformed fields fall back to defaults, so a hand-edited or older file never
 * breaks loading.
 */
export function normalizeSettings(raw: unknown): PluginSettings {
  const d = DEFAULT_SETTINGS;
  if (!isObject(raw)) return { ...d, folders: [] };
  const str = (v: unknown): boolean => typeof v === "string";
  const num = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v >= 0;
  const bool = (v: unknown): boolean => typeof v === "boolean";
  const folders: ManagedFolder[] = [];
  const seen = new Set<string>();
  for (const f of Array.isArray(raw.folders) ? raw.folders : []) {
    const n = normalizeFolder(f);
    if (n && !seen.has(n.id)) {
      seen.add(n.id);
      folders.push(n);
    }
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    gitPath: pick(raw.gitPath, d.gitPath, str),
    refreshSeconds: pick(raw.refreshSeconds, d.refreshSeconds, num),
    commitTemplate: pick(raw.commitTemplate, d.commitTemplate, str),
    pullStrategy: raw.pullStrategy === "ff-only" ? "ff-only" : "merge",
    confirmRisky: pick(raw.confirmRisky, d.confirmRisky, bool),
    statusBar: pick(raw.statusBar, d.statusBar, bool),
    backupDir: pick(raw.backupDir, d.backupDir, str),
    autoFetchMinutes: pick(raw.autoFetchMinutes, d.autoFetchMinutes, num),
    notifyOnIncoming: pick(raw.notifyOnIncoming, d.notifyOnIncoming, bool),
    autoPullWhenSafe: pick(raw.autoPullWhenSafe, d.autoPullWhenSafe, bool),
    autoUpdatePointer: pick(raw.autoUpdatePointer, d.autoUpdatePointer, bool),
    folders,
  };
}
