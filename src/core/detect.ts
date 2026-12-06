import { resolve } from "node:path";
import { GitError } from "../git/errors";
import type { GitRunner } from "../git/runner";
import type { PathModel } from "./paths";

/** Where the vault sits relative to a Git repository. */
export type ParentKind = "none" | "root" | "above";

/** Facts about the vault's parent repository. */
export interface ParentInfo {
  kind: ParentKind;
  /** Present unless `kind` is `none`. */
  model?: PathModel;
}

/** Something the user can act on, shown as a banner. */
export interface EnvIssue {
  code: "git-missing" | "subtree-missing";
  message: string;
  /** Which UI action resolves it. */
  action?: "open-settings" | "learn-more";
}

/** Everything the plugin knows about its Git environment. */
export interface EnvState {
  /** Absolute vault folder. */
  vaultAbs: string;
  git: { ok: boolean; version?: string; path?: string };
  /** True when `git subtree` exists; subtree actions are disabled otherwise (REQ-1.0.7). */
  subtree: boolean;
  parent: ParentInfo;
  issues: EnvIssue[];
}

/** Options for {@link detectEnvironment}. */
export interface DetectOptions {
  runner: GitRunner;
  vaultAbs: string;
  /** User-configured executable path from settings; empty means "find it". */
  configuredGitPath?: string;
  /** Extra executable locations tried last. Defaults to the usual Git for Windows location. */
  fallbacks?: readonly string[];
  /** Try plain `git` from PATH after the configured path. Default true; tests turn it off. */
  searchPath?: boolean;
}

/** Default fallback locations when `git` is not on PATH. */
function defaultFallbacks(): string[] {
  return process.platform === "win32" ? ["C:\\Program Files\\Git\\cmd\\git.exe"] : [];
}

/**
 * Finds a working Git executable, trying the configured path, then `git` on
 * PATH, then platform fallbacks, and points the runner at the first that works.
 * @returns the version string and the path chosen, or `null` when none works.
 */
export async function locateGit(
  runner: GitRunner,
  configured: string | undefined,
  fallbacks: readonly string[],
  searchPath = true,
): Promise<{ version: string; path: string } | null> {
  const candidates = [configured?.trim() || undefined, searchPath ? "git" : undefined, ...fallbacks].filter(
    (c): c is string => !!c,
  );
  for (const candidate of [...new Set(candidates)]) {
    runner.setGitPath(candidate);
    try {
      const { stdout } = await runner.run({ cwd: process.cwd(), args: ["--version"], target: "other", timeoutMs: 10000 });
      return { version: stdout.trim().replace(/^git version\s+/, ""), path: candidate };
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
    }
  }
  return null;
}

/**
 * True when `git subtree` is installed. A missing command prints
 * "'subtree' is not a git command"; an installed one prints its usage and
 * exits non-zero, so the exit code alone says nothing.
 */
export async function hasSubtree(runner: GitRunner): Promise<boolean> {
  const r = await runner.run({ cwd: process.cwd(), args: ["subtree"], target: "other", allowFailure: true, timeoutMs: 10000 });
  return !/is not a git command/i.test(r.stderr + r.stdout);
}

/**
 * Locates the parent repository by asking Git from inside the vault. A repository
 * above the vault is found the same way, which is why `--show-prefix` yields the offset.
 */
export async function findParent(runner: GitRunner, vaultAbs: string): Promise<ParentInfo> {
  const r = await runner.run({
    cwd: vaultAbs,
    args: ["rev-parse", "--show-toplevel", "--show-prefix"],
    target: "other",
    readOnly: true,
    allowFailure: true,
  });
  if (r.code !== 0) return { kind: "none" };
  const [top = "", prefix = ""] = r.stdout.split("\n");
  if (!top) return { kind: "none" };
  const offset = prefix.replace(/\/+$/, "");
  return {
    kind: offset === "" ? "root" : "above",
    model: { vaultAbs, repoRoot: resolve(top), offset },
  };
}

/**
 * Works out the whole Git environment: executable, subtree support and parent
 * repository. Never throws for a missing Git; it reports an issue instead, so
 * the UI can explain and disable actions (REQ-1.0.6).
 */
export async function detectEnvironment(opts: DetectOptions): Promise<EnvState> {
  const issues: EnvIssue[] = [];
  const found = await locateGit(opts.runner, opts.configuredGitPath, opts.fallbacks ?? defaultFallbacks(), opts.searchPath ?? true);
  if (!found) {
    issues.push({
      code: "git-missing",
      message: "Git was not found. Install Git or set its location in the plugin settings.",
      action: "open-settings",
    });
    return { vaultAbs: opts.vaultAbs, git: { ok: false }, subtree: false, parent: { kind: "none" }, issues };
  }
  const subtree = await hasSubtree(opts.runner);
  if (!subtree) {
    issues.push({
      code: "subtree-missing",
      message: "This Git installation has no subtree command, so subtree folders are unavailable. Submodule and independent folders still work.",
      action: "learn-more",
    });
  }
  const parent = await findParent(opts.runner, opts.vaultAbs);
  return { vaultAbs: opts.vaultAbs, git: { ok: true, version: found.version, path: found.path }, subtree, parent, issues };
}
