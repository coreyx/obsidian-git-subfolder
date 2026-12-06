/**
 * Test fixtures that build real Git repositories in temporary directories.
 * Real Git, not mocks, because the plugin's risks are Git behaviours (locks,
 * gitlinks, subtree rules) that a mock would hide. Every command runs with an
 * isolated configuration so the developer's own Git setup cannot change results.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GitRunner } from "../src/git/runner";
import { CommandLog } from "../src/git/log";

/** Folder names that have broken naive path handling: spaces and a non-ASCII character. */
export const AWKWARD_NAME = "Agent Notes é";

/** Environment that hides the user's global and system Git config and fixes identity. */
export const isolatedEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test Author",
  GIT_AUTHOR_EMAIL: "author@example.com",
  GIT_COMMITTER_NAME: "Test Author",
  GIT_COMMITTER_EMAIL: "author@example.com",
  // Local-path remotes are used as stand-ins for a hosted remote.
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "protocol.file.allow",
  GIT_CONFIG_VALUE_0: "always",
  GIT_CONFIG_KEY_1: "core.autocrlf",
  GIT_CONFIG_VALUE_1: "false",
};

/** Runs git synchronously for fixture setup; returns trimmed stdout and throws on failure. */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "core.quotepath=false", ...args], { cwd, env: isolatedEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** True when `git subtree` is installed; subtree tests skip with a clear reason otherwise. */
export const hasSubtree: boolean = (() => {
  const r = spawnSync("git", ["subtree"], { env: isolatedEnv, encoding: "utf8" });
  return !/is not a git command/.test(r.stderr ?? "");
})();

/** Writes a file, creating parent folders. */
export function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** A throwaway directory tree with helpers to build repositories inside it. */
export class Sandbox {
  /** Absolute path of the sandbox root. */
  // Resolved so Windows 8.3 short names (RUNNER~1) match the long paths Git reports.
  readonly root: string = realpathSync.native(mkdtempSync(join(tmpdir(), "gsf-")));

  /** Removes everything. Call from `afterEach`. */
  cleanup(): void {
    rmSync(this.root, { recursive: true, force: true });
  }

  /** A path inside the sandbox. */
  path(...parts: string[]): string {
    return join(this.root, ...parts);
  }

  /**
   * Creates a bare repository that stands in for a hosted remote.
   * @returns its absolute path (usable as a URL).
   */
  remote(name = "remote.git"): string {
    const p = this.path(name);
    mkdirSync(p, { recursive: true });
    git(p, "init", "-q", "--bare", "-b", "main");
    return p;
  }

  /**
   * Creates a working clone of a remote with one initial commit pushed, so the
   * remote has a `main` branch. Used to seed remotes and to act as "the agent".
   * @param files Files to commit, relative path to content.
   */
  seeded(remote: string, name = "agent-clone", files: Record<string, string> = { "README.md": "seed\n" }): string {
    const dir = this.path(name);
    git(this.root, "clone", "-q", remote, dir);
    git(dir, "checkout", "-q", "-B", "main");
    for (const [rel, content] of Object.entries(files)) write(join(dir, rel), content);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "seed");
    git(dir, "push", "-q", "-u", "origin", "main");
    return dir;
  }

  /** Clones a remote into a new working directory on `main`. */
  clone(remote: string, name: string): string {
    const dir = this.path(name);
    git(this.root, "clone", "-q", remote, dir);
    return dir;
  }

  /**
   * Creates a parent ("vault") repository with an initial commit.
   * @param vaultSubdir When set, the repository root is the sandbox folder and
   *   the vault is this subfolder (the "repo above the vault" case).
   * @returns the repository root and the vault folder.
   */
  parent(opts: { name?: string; vaultSubdir?: string } = {}): { root: string; vault: string } {
    const root = this.path(opts.name ?? "parent");
    mkdirSync(root, { recursive: true });
    git(root, "init", "-q", "-b", "main");
    const vault = opts.vaultSubdir ? join(root, opts.vaultSubdir) : root;
    write(join(vault, "Home.md"), "# Home\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "init");
    return { root, vault };
  }
}

/** A snapshot of a repository's index and config, to prove an operation left them alone. */
export function snapshotRepo(repoRoot: string): { index: string; config: string; staged: string } {
  return {
    index: git(repoRoot, "ls-files", "-s"),
    config: readFileSync(join(repoRoot, ".git", "config"), "utf8"),
    staged: git(repoRoot, "diff", "--cached", "--name-status"),
  };
}

/** A runner wired to the isolated environment and a fresh log. */
export function makeRunner(): GitRunner {
  return new GitRunner({ gitPath: "git", log: new CommandLog(), baseEnv: isolatedEnv });
}
