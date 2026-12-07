import { isBuiltinHost, normalizeHostName, normalizeWebUrl } from "./core/hosts";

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
  /** The user asked not to be warned about links that leave this folder. */
  ignoreOutbound?: boolean;
}

/** The kind of Git host a remote lives on, which decides its web addresses and how pull requests are read. */
export type HostKind = "github" | "gitlab" | "bitbucket" | "forgejo";

/**
 * A server the user told the plugin about, usually self-hosted. The token for
 * pull requests is never stored here: `tokenSecretId` is only the *name* of a
 * secret in Obsidian's secret storage.
 */
export interface CustomHost {
  /** Lowercase host name without scheme, port or path, for example `git.example.com`. */
  host: string;
  kind: HostKind;
  /** The server's web address when it is not simply `https://<host>` (a port or a sub-folder). */
  webUrl?: string;
  /** Name of the Obsidian secret holding an access token (Forgejo only). */
  tokenSecretId?: string;
}

/** How a pull is performed. Rebase is deliberately not offered (design D10). */
export type PullStrategy = "merge" | "ff-only";

/** All persisted settings. */
/** What the last link repair changed, with where each link ended up. */
export interface LinkFixRecord {
  at: number;
  changes: { source: string; original: string; replacement: string; start: number }[];
}

/**
 * A project the user put away. It holds what is needed to point at its remote
 * resources and to bring it back; never credentials or local paths.
 */
export interface ArchivedProject {
  /** The folder as it was listed, so restoring puts back the same entry (id, mode, records). */
  folder: ManagedFolder;
  /** True when the files were deleted from the vault; false when they were left in place. */
  removed: boolean;
  /** The remote's address without credentials. */
  remoteUrl?: string;
  /** The branch that was checked out. */
  branch?: string;
  /** The latest commit when it was archived. */
  last?: { sha: string; subject: string; time: number };
  /** For a partial folder: what to include again on restore. */
  sparse?: { paths: string[]; partial: boolean; specdevship: boolean };
  /** When it was archived, as an ISO date. */
  archivedAt: string;
}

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
  /** Show open pull requests for the selected folder (off by default; makes network calls). */
  showPullRequests: boolean;
  /** Path to the GitHub CLI; empty means find it. */
  ghPath: string;
  /** Program that opens a terminal in a folder; empty means choose one for the system. */
  terminalPath: string;
  /** Most Git commands running at once across every folder (1 to 16). */
  parallelGit: number;
  /** After a pull that moves files, look for links in the vault that it broke (read-only). */
  checkLinksAfterPull: boolean;
  /** Offer to fix, and fix, links inside the managed folder as well as outside it. */
  fixLinksInFolder: boolean;
  /** Warn when a note in a managed folder links to a file outside it. */
  warnOutboundLinks: boolean;
  /** Fix broken links automatically after a pull (only when Obsidian's own link updating is on). */
  fixLinksAutomatically: boolean;
  /** Servers beyond the built-in hosts. */
  customHosts: CustomHost[];
  /** The last link repair, kept so it can be undone. Link text and note paths only, never note contents. */
  lastLinkFix?: LinkFixRecord;
  folders: ManagedFolder[];
  /** Projects put away with "Archive…". They cost nothing until restored. */
  archived: ArchivedProject[];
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
  showPullRequests: false,
  ghPath: "",
  terminalPath: "",
  parallelGit: 6,
  checkLinksAfterPull: true,
  fixLinksInFolder: false,
  warnOutboundLinks: false,
  fixLinksAutomatically: false,
  customHosts: [],
  folders: [],
  archived: [],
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
  if (raw.ignoreOutbound === true) folder.ignoreOutbound = true;
  return folder;
}

/** Keeps archived projects that are well formed and not also in the active list. */
function normalizeArchived(raw: unknown, activeIds: ReadonlySet<string>): ArchivedProject[] {
  const out: ArchivedProject[] = [];
  const seen = new Set<string>();
  for (const a of Array.isArray(raw) ? raw : []) {
    if (!isObject(a) || typeof a.archivedAt !== "string") continue;
    const folder = normalizeFolder(a.folder);
    if (!folder || seen.has(folder.id) || activeIds.has(folder.id)) continue;
    seen.add(folder.id);
    const item: ArchivedProject = { folder, removed: a.removed === true, archivedAt: a.archivedAt };
    if (typeof a.remoteUrl === "string") item.remoteUrl = a.remoteUrl;
    if (typeof a.branch === "string") item.branch = a.branch;
    if (isObject(a.last) && typeof a.last.sha === "string" && typeof a.last.subject === "string" && typeof a.last.time === "number") {
      item.last = { sha: a.last.sha, subject: a.last.subject, time: a.last.time };
    }
    if (isObject(a.sparse) && Array.isArray(a.sparse.paths) && a.sparse.paths.every((p) => typeof p === "string")) {
      item.sparse = { paths: a.sparse.paths as string[], partial: a.sparse.partial !== false, specdevship: a.sparse.specdevship === true };
    }
    out.push(item);
  }
  return out;
}

/** Validates one stored server entry; returns `null` for anything malformed. */
function normalizeCustomHost(raw: unknown): CustomHost | null {
  if (!isObject(raw) || typeof raw.host !== "string") return null;
  const host = normalizeHostName(raw.host);
  const kind: HostKind | undefined = raw.kind === "github" || raw.kind === "gitlab" || raw.kind === "bitbucket" || raw.kind === "forgejo" ? raw.kind : undefined;
  if (!host || !kind) return null;
  const out: CustomHost = { host, kind };
  const web = typeof raw.webUrl === "string" ? normalizeWebUrl(raw.webUrl) : undefined;
  if (web) out.webUrl = web;
  if (typeof raw.tokenSecretId === "string" && raw.tokenSecretId) out.tokenSecretId = raw.tokenSecretId;
  return out;
}

/**
 * Turns whatever `loadData()` returned into valid settings. Unknown or
 * malformed fields fall back to defaults, so a hand-edited or older file never
 * breaks loading.
 */
/** Keeps a saved link repair only if every entry is well formed. */
function normalizeLinkFix(raw: unknown): LinkFixRecord | undefined {
  if (!isObject(raw) || typeof raw.at !== "number" || !Array.isArray(raw.changes)) return undefined;
  const changes: LinkFixRecord["changes"] = [];
  for (const c of raw.changes.slice(0, 5000)) {
    if (isObject(c) && typeof c.source === "string" && typeof c.original === "string" && typeof c.replacement === "string" && typeof c.start === "number" && c.start >= 0) {
      changes.push({ source: c.source, original: c.original, replacement: c.replacement, start: c.start });
    }
  }
  return changes.length > 0 ? { at: raw.at, changes } : undefined;
}

export function normalizeSettings(raw: unknown): PluginSettings {
  const d = DEFAULT_SETTINGS;
  if (!isObject(raw)) return { ...d, folders: [], archived: [] };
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
  const lastLinkFix = normalizeLinkFix(raw.lastLinkFix);
  const customHosts: CustomHost[] = [];
  const seenHosts = new Set<string>();
  for (const h of Array.isArray(raw.customHosts) ? raw.customHosts : []) {
    const n = normalizeCustomHost(h);
    if (n && !seenHosts.has(n.host) && !isBuiltinHost(n.host)) {
      seenHosts.add(n.host);
      customHosts.push(n);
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
    showPullRequests: pick(raw.showPullRequests, d.showPullRequests, bool),
    ghPath: pick(raw.ghPath, d.ghPath, str),
    terminalPath: pick(raw.terminalPath, d.terminalPath, str),
    parallelGit: pick(raw.parallelGit, d.parallelGit, (v) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 16),
    checkLinksAfterPull: pick(raw.checkLinksAfterPull, d.checkLinksAfterPull, bool),
    fixLinksInFolder: pick(raw.fixLinksInFolder, d.fixLinksInFolder, bool),
    warnOutboundLinks: pick(raw.warnOutboundLinks, d.warnOutboundLinks, bool),
    fixLinksAutomatically: pick(raw.fixLinksAutomatically, d.fixLinksAutomatically, bool),
    customHosts,
    ...(lastLinkFix ? { lastLinkFix } : {}),
    folders,
    archived: normalizeArchived(raw.archived, new Set(folders.map((f) => f.id))),
  };
}
