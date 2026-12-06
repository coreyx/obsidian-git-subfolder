import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GitError } from "../git/errors";
import type { ParentGuard } from "../git/guard";
import { parseGitmodules, parseLsFilesStage } from "../git/parse";
import type { GitRunner } from "../git/runner";
import type { EnvState } from "./detect";
import { absFromVault, repoRel } from "./paths";

/** What a folder is, as far as Git can tell right now (design D1). */
export type FolderKind =
  | "missing"
  | "plain"
  | "independent"
  | "submodule"
  | "subtree"
  | "exposed"
  | "broken-gitlink"
  | "tracked-and-nested"
  | "standalone-no-parent"
  | "not-applicable";

/** A condition the UI should surface prominently. */
export interface Warning {
  code: "exposed" | "broken-gitlink" | "tracked-and-nested";
  message: string;
}

/** Classification result with the evidence behind it. */
export interface FolderState {
  kind: FolderKind;
  /** Short explanations, shown on request ("why is this exposed?"). */
  reasons: string[];
  warnings: Warning[];
  /** Present when the folder has its own repository. */
  nested?: { initialized: boolean };
  /** Repo-relative path used in Git commands for the parent. */
  repoPath?: string;
}

/** Inputs to {@link classifyFolder}. */
export interface ClassifyInput {
  runner: GitRunner;
  env: EnvState;
  /** Required whenever the vault has a parent repository. */
  guard?: ParentGuard;
  /** Vault-relative folder. */
  vaultRel: string;
  /** The registry says this folder is a subtree (used when history cannot show it). */
  registeredSubtree?: boolean;
}

/** True when a path exists. */
async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Classifies one folder by reading Git, never by trusting stored settings, so
 * the answer stays right when the user runs Git by hand (REQ-1.0.4).
 * All parent queries are read-only and path-scoped.
 */
export async function classifyFolder(input: ClassifyInput): Promise<FolderState> {
  const { env, vaultRel } = input;
  const model = env.parent.model;
  const abs = model ? absFromVault(model, vaultRel) : resolve(env.vaultAbs, ...vaultRel.split("/").filter(Boolean));
  if (!(await exists(abs))) return { kind: "missing", reasons: ["The folder does not exist"], warnings: [] };
  const ownGit = await exists(join(abs, ".git"));

  if (env.parent.kind === "none") {
    return ownGit
      ? { kind: "standalone-no-parent", reasons: ["Has its own repository; the vault has none"], warnings: [], nested: { initialized: true } }
      : { kind: "not-applicable", reasons: ["No parent repository and no repository of its own"], warnings: [] };
  }

  const guard = input.guard;
  if (!guard) throw new GitError("Unknown", "A parent guard is required when the vault has a parent repository.");
  const path = repoRel(model!, vaultRel);

  const entries = parseLsFilesStage(
    (await guard.readQuery(["ls-files", "--stage", "-z", "--", path])).stdout,
  );
  const gitlink = entries.find((e) => e.mode === "160000" && e.path === path);
  const trackedFiles = entries.filter((e) => e.mode !== "160000");

  if (gitlink) {
    const modules = parseGitmodules(
      (await guard.readQuery(["config", "-f", ".gitmodules", "--null", "--get-regexp", "^submodule\\."], { allowFailure: true })).stdout,
    );
    const declared = modules.some((m) => m.path === path);
    if (declared) {
      return {
        kind: "submodule",
        reasons: [ownGit ? "Registered in .gitmodules and checked out" : "Registered in .gitmodules but not checked out"],
        warnings: [],
        nested: { initialized: ownGit },
        repoPath: path,
      };
    }
    return {
      kind: "broken-gitlink",
      reasons: ["The vault repository records this folder as an embedded repository, but .gitmodules has no entry for it"],
      warnings: [
        {
          code: "broken-gitlink",
          message: "The vault repository records this folder as a pointer that cannot be restored. Fix it to keep your backups usable.",
        },
      ],
      nested: { initialized: ownGit },
      repoPath: path,
    };
  }

  if (ownGit) {
    const ignored = await guard.readQuery(["check-ignore", "-q", "--", path], { allowFailure: true });
    if (ignored.code === 0) {
      return { kind: "independent", reasons: ["Has its own repository and the vault repository ignores it"], warnings: [], nested: { initialized: true }, repoPath: path };
    }
    if (trackedFiles.length > 0) {
      return {
        kind: "tracked-and-nested",
        reasons: ["The vault repository tracks files here and the folder also has its own repository"],
        warnings: [
          {
            code: "tracked-and-nested",
            message: "Both the vault repository and a repository inside this folder claim these files. Choose which one should own them.",
          },
        ],
        nested: { initialized: true },
        repoPath: path,
      };
    }
    return {
      kind: "exposed",
      reasons: ["Has its own repository, is not registered as a submodule, and is not excluded from the vault repository"],
      warnings: [
        {
          code: "exposed",
          message: "The next whole-vault backup (git add -A) will record this folder as a broken embedded repository. Make it independent to keep it out of your backups.",
        },
      ],
      nested: { initialized: true },
      repoPath: path,
    };
  }

  if (trackedFiles.length > 0) {
    const isSubtree =
      input.registeredSubtree === true ||
      (
        await guard.readQuery(
          ["log", "-1", "--format=%H", "--fixed-strings", `--grep=git-subtree-dir: ${path}`],
          { allowFailure: true },
        )
      ).stdout.trim() !== "";
    return isSubtree
      ? { kind: "subtree", reasons: ["The vault repository tracks the files and its history records a subtree"], warnings: [], repoPath: path }
      : { kind: "plain", reasons: ["Ordinary files tracked by the vault repository"], warnings: [], repoPath: path };
  }
  return { kind: "plain", reasons: ["Ordinary folder"], warnings: [], repoPath: path };
}
