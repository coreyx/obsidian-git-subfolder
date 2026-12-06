/**
 * Pure parsers for Git's machine-readable output. They take text and return
 * data, with no process access, so they can be tested against captured output
 * and reused by every mode. NUL-separated formats (`-z`) are used wherever Git
 * offers them because file names may contain spaces, quotes or newlines.
 */

/** One entry of `git status --porcelain=v2`. */
export interface StatusChange {
  /** Path relative to the directory git ran in's repository root. */
  path: string;
  /** Original path for a rename or copy. */
  orig?: string;
  /** Index (staged) status letter, `.` when unchanged. */
  index: string;
  /** Working-tree status letter, `.` when unchanged. */
  worktree: string;
  kind: "ordinary" | "rename" | "unmerged" | "untracked" | "ignored";
  /** True for a submodule entry (a gitlink). */
  isSubmodule: boolean;
}

/** Branch header information from `status --branch`. */
export interface BranchInfo {
  oid?: string;
  /** Branch name, or `undefined` when HEAD is detached. */
  head?: string;
  detached: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
}

/** Result of {@link parseStatusV2}. */
export interface ParsedStatus {
  branch: BranchInfo;
  changes: StatusChange[];
}

/**
 * Parses `git status --porcelain=v2 --branch -z`.
 * @param out Raw standard output.
 */
export function parseStatusV2(out: string): ParsedStatus {
  const branch: BranchInfo = { detached: false, ahead: 0, behind: 0 };
  const changes: StatusChange[] = [];
  const tokens = out.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!t) continue;
    if (t.startsWith("# ")) {
      const [key, ...rest] = t.slice(2).split(" ");
      const value = rest.join(" ");
      if (key === "branch.oid") branch.oid = value === "(initial)" ? undefined : value;
      else if (key === "branch.head") {
        if (value === "(detached)") branch.detached = true;
        else branch.head = value;
      } else if (key === "branch.upstream") branch.upstream = value;
      else if (key === "branch.ab") {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) {
          branch.ahead = Number(m[1]);
          branch.behind = Number(m[2]);
        }
      }
      continue;
    }
    const type = t[0];
    if (type === "1") {
      // 1 XY sub mH mI mW hH hI path   (path may contain spaces: take the 9th field onward)
      const f = splitFields(t, 9);
      changes.push(entry(f[1]!, f[2]!, f[8]!, "ordinary"));
    } else if (type === "2") {
      // 2 XY sub mH mI mW hH hI Xscore path, followed by the original path as the next token
      const f = splitFields(t, 10);
      const orig = tokens[++i];
      changes.push({ ...entry(f[1]!, f[2]!, f[9]!, "rename"), orig });
    } else if (type === "u") {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const f = splitFields(t, 11);
      changes.push(entry(f[1]!, f[2]!, f[10]!, "unmerged"));
    } else if (type === "?") {
      changes.push({ path: t.slice(2), index: "?", worktree: "?", kind: "untracked", isSubmodule: false });
    } else if (type === "!") {
      changes.push({ path: t.slice(2), index: "!", worktree: "!", kind: "ignored", isSubmodule: false });
    }
  }
  return { branch, changes };
}

/** Splits at most `n` space-separated fields; the last field keeps any further spaces. */
function splitFields(line: string, n: number): string[] {
  const out: string[] = [];
  let rest = line;
  for (let i = 0; i < n - 1; i++) {
    const idx = rest.indexOf(" ");
    if (idx < 0) break;
    out.push(rest.slice(0, idx));
    rest = rest.slice(idx + 1);
  }
  out.push(rest);
  return out;
}

/** Builds a change from the XY and submodule fields. */
function entry(xy: string, sub: string, path: string, kind: StatusChange["kind"]): StatusChange {
  return { path, index: xy[0] ?? ".", worktree: xy[1] ?? ".", kind, isSubmodule: sub.startsWith("S") };
}

/**
 * Parses the output of `git rev-list --left-right --count A...B`.
 * @returns `left` is commits only in A, `right` only in B.
 */
export function parseLeftRight(out: string): { left: number; right: number } {
  const [l, r] = out.trim().split(/\s+/);
  return { left: Number(l) || 0, right: Number(r) || 0 };
}

/** One line of `git submodule status`. */
export interface SubmoduleStatus {
  path: string;
  sha: string;
  /** Not initialized (`-` prefix). */
  uninitialized: boolean;
  /** Checked out commit differs from the recorded one (`+` prefix). */
  modified: boolean;
  /** Has merge conflicts (`U` prefix). */
  conflicted: boolean;
}

/** Parses `git submodule status` output. */
export function parseSubmoduleStatus(out: string): SubmoduleStatus[] {
  const result: SubmoduleStatus[] = [];
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    const prefix = line[0] ?? " ";
    const m = /^.([0-9a-f]+) (.+?)(?: \(.*\))?$/.exec(line);
    if (!m) continue;
    result.push({
      sha: m[1]!,
      path: m[2]!,
      uninitialized: prefix === "-",
      modified: prefix === "+",
      conflicted: prefix === "U",
    });
  }
  return result;
}

/** A submodule declared in `.gitmodules`. */
export interface GitmodulesEntry {
  name: string;
  path?: string;
  url?: string;
  branch?: string;
}

/**
 * Parses `git config -f .gitmodules --null --get-regexp ^submodule\.`.
 * Each record is `key\nvalue` separated by NUL; names may themselves contain dots.
 */
export function parseGitmodules(out: string): GitmodulesEntry[] {
  const byName = new Map<string, GitmodulesEntry>();
  for (const rec of out.split("\0")) {
    if (!rec) continue;
    const nl = rec.indexOf("\n");
    const key = nl < 0 ? rec : rec.slice(0, nl);
    const value = nl < 0 ? "" : rec.slice(nl + 1);
    const m = /^submodule\.(.+)\.([^.]+)$/.exec(key);
    if (!m) continue;
    const name = m[1]!;
    const variable = m[2]!;
    const e = byName.get(name) ?? { name };
    if (variable === "path") e.path = value;
    else if (variable === "url") e.url = value;
    else if (variable === "branch") e.branch = value;
    byName.set(name, e);
  }
  return [...byName.values()];
}

/** A commit from {@link LOG_FORMAT}. */
export interface CommitSummary {
  sha: string;
  author: string;
  /** Unix seconds. */
  time: number;
  subject: string;
}

/** `--format` string that {@link parseLog} understands (unit separators between fields). */
export const LOG_FORMAT = "%H%x1f%an%x1f%at%x1f%s%x1e";

/** Parses `git log` output produced with {@link LOG_FORMAT}. */
export function parseLog(out: string): CommitSummary[] {
  return out
    .split("\x1e")
    .map((r) => r.replace(/^\n/, ""))
    .filter((r) => r.length > 0)
    .map((r) => {
      const [sha = "", author = "", time = "0", subject = ""] = r.split("\x1f");
      return { sha, author, time: Number(time), subject };
    });
}

/** A file change from `diff --name-status -z`. */
export interface FileChange {
  /** Status letter: A, M, D, R, C, T. */
  status: string;
  path: string;
  /** Original path for renames and copies. */
  orig?: string;
}

/** Parses `git diff --name-status -z` output. */
export function parseNameStatus(out: string): FileChange[] {
  const t = out.split("\0");
  const result: FileChange[] = [];
  for (let i = 0; i < t.length; i++) {
    const status = t[i];
    if (!status) continue;
    const letter = status[0]!;
    if (letter === "R" || letter === "C") {
      result.push({ status: letter, orig: t[i + 1], path: t[i + 2] ?? "" });
      i += 2;
    } else {
      result.push({ status: letter, path: t[i + 1] ?? "" });
      i += 1;
    }
  }
  return result;
}

/** One index entry from `git ls-files -s -z`. */
export interface IndexEntry {
  mode: string;
  sha: string;
  stage: number;
  path: string;
}

/** Parses `git ls-files --stage -z`. A mode of `160000` is a gitlink (submodule pointer). */
export function parseLsFilesStage(out: string): IndexEntry[] {
  return out
    .split("\0")
    .filter(Boolean)
    .map((rec) => {
      const tab = rec.indexOf("\t");
      const [mode = "", sha = "", stage = "0"] = rec.slice(0, tab).split(" ");
      return { mode, sha, stage: Number(stage), path: rec.slice(tab + 1) };
    });
}
