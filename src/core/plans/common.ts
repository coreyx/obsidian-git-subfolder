import { readdir } from "node:fs/promises";
import { findBusyMarkers } from "../../git/locks";
import { archiveFolder } from "../archive";
import type { PlanContext, PlanStep, PreflightCheck } from "../plan";

/** Folders an archive must never land inside. */
function keepOut(ctx: PlanContext): string[] {
  return [ctx.model.vaultAbs, ctx.model.repoRoot];
}

/**
 * A step that copies a folder, repository included, outside the vault. It
 * records the path as archived so later destructive steps are allowed to run
 * (design D8).
 * @param abs Absolute folder to archive.
 * @param label Name used in the archive folder.
 */
export function archiveStep(abs: string, label: string): PlanStep {
  return {
    id: `archive:${label}`,
    title: `Archive “${label}” outside the vault`,
    target: "fs",
    commands: [],
    effects: [`Copies the folder and its repository to a new folder in your archive location. Nothing is removed by this step.`],
    destructive: false,
    async run(ctx) {
      const result = await archiveFolder({ runner: ctx.runner, sourceAbs: abs, label, destRoot: ctx.archiveRoot, keepOut: keepOut(ctx) });
      ctx.archives.push(result);
      ctx.archived.add(abs);
    },
  };
}

/** Blocks when there is no parent repository, saying how to proceed (REQ-1.0.5). */
export function parentPresent(): PreflightCheck {
  return {
    id: "parent-present",
    title: "The vault has a Git repository",
    blocking: true,
    async run(ctx) {
      return ctx.env.parent.kind === "none"
        ? { ok: false, message: "The vault is not a Git repository yet. Initialize one first, or use the folder on its own." }
        : { ok: true };
    },
  };
}

/** Blocks while the vault repository has a lock or an unfinished operation (REQ-9.0.4). */
export function noBusyParent(): PreflightCheck {
  return {
    id: "no-lock",
    title: "The vault repository is not busy",
    blocking: true,
    async run(ctx) {
      if (!ctx.env.parent.model) return { ok: true };
      const busy = await findBusyMarkers(ctx.runner, ctx.env.parent.model.repoRoot);
      return busy.length === 0 ? { ok: true } : { ok: false, message: `Another Git operation is in progress (${busy.join(", ")}).` };
    },
  };
}

/** Blocks when Git is unavailable. */
export function gitAvailable(): PreflightCheck {
  return {
    id: "git",
    title: "Git is available",
    blocking: true,
    async run(ctx) {
      return ctx.env.git.ok ? { ok: true } : { ok: false, message: "Git was not found. Set its location in the plugin settings." };
    },
  };
}

/** Blocks subtree plans when `git subtree` is missing (REQ-1.0.7). */
export function subtreeAvailable(): PreflightCheck {
  return {
    id: "subtree",
    title: "Git subtree is available",
    blocking: true,
    async run(ctx) {
      return ctx.env.subtree ? { ok: true } : { ok: false, message: "This Git installation has no subtree command." };
    },
  };
}

/**
 * Blocks when nothing is staged in the vault repository under `repoPath`, so
 * a later commit of that path cannot include half-finished staged work.
 */
export function nothingStagedUnder(repoPath: string): PreflightCheck {
  return {
    id: "path-clean",
    title: "No staged changes in the folder",
    blocking: true,
    async run(ctx) {
      if (!ctx.guard) return { ok: true };
      const r = await ctx.guard.readQuery(["diff", "--cached", "--quiet", "--", repoPath], { allowFailure: true });
      return r.code === 0 ? { ok: true } : { ok: false, message: "The vault repository has staged changes in this folder. Commit or unstage them first." };
    },
  };
}

/** Blocks when a remote cannot be reached without a prompt (REQ-7.0.3). */
export function remoteReachable(url: string): PreflightCheck {
  return {
    id: "remote",
    title: "The remote can be reached",
    blocking: true,
    async run(ctx) {
      const r = await ctx.runner.run({ cwd: ctx.model.vaultAbs, args: ["ls-remote", "--exit-code", "--heads", url], target: "other", timeoutMs: 20000, allowFailure: true });
      if (r.code === 0 || r.code === 2) return { ok: true };
      return { ok: false, message: "The remote could not be reached. Check the address, your network and your credentials." };
    },
  };
}

/** Blocks when a folder that must be empty or absent has files in it (REQ-7.0.12). */
export function emptyOrMissing(abs: string): PreflightCheck {
  return {
    id: "path-empty",
    title: "The target folder is empty or does not exist",
    blocking: true,
    async run() {
      try {
        const entries = await readdir(abs);
        return entries.length === 0 ? { ok: true } : { ok: false, message: "The folder already has files. Choose a route that keeps them, or a different folder." };
      } catch {
        return { ok: true };
      }
    },
  };
}
