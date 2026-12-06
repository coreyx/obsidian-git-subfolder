import { cp, readFile, rename, rm, stat, unlink } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { UserError } from "../../git/errors";
import { parseGitmodules } from "../../git/parse";
import type { FolderMode, ManagedFolder } from "../../settings";
import { excludeFilePath, excludePattern, removeLine, addLine } from "../exclude";
import { absFromVault, repoRel } from "../paths";
import type { Plan, PlanContext, PlanStep, PreflightCheck } from "../plan";
import { NestedRepo } from "../repo";
import { archiveStep, gitAvailable, noBusyParent } from "./common";

/** What the user wants to happen to the folder. */
export type FinishOutcome =
  | "keep" // Finish and keep the files as ordinary vault files
  | "remove" // Finish and remove the folder
  | "stop" // Stop managing only: forget the folder in the plugin
  | "independent"; // Keep the files and the repository, excluded from the vault repository

/** What the user chose in the teardown wizard. */
export interface FinishSpec {
  folder: ManagedFolder;
  outcome: FinishOutcome;
  /** Copy the folder and repository outside the vault first. Default true; false means the user declined. */
  archive?: boolean;
  /** Push committed work to the remote before finishing. */
  pushFirst?: boolean;
  /** Also make one scoped vault commit for the submodule removal (never done unless ticked). */
  commitParent?: boolean;
  /** `independent` from a subtree with no repository of its own: create one, with this remote. */
  initRepoUrl?: string;
}

/** Folder name the user must type before files are removed. */
export function confirmPhraseFor(folder: ManagedFolder): string {
  return folder.path.split("/").pop() ?? folder.path;
}

/** Facts about the nested repository found at run time. */
async function nestedFacts(ctx: PlanContext, abs: string): Promise<{ unpushed: boolean; dirty: boolean; stashes: number; hasRepo: boolean }> {
  const hasRepo = await stat(join(abs, ".git")).then(() => true, () => false);
  if (!hasRepo) return { unpushed: false, dirty: false, stashes: 0, hasRepo };
  const repo = new NestedRepo({ runner: ctx.runner, queue: ctx.queue }, abs);
  const st = await repo.status();
  const stash = await ctx.runner.run({ cwd: abs, args: ["stash", "list"], target: "nested", readOnly: true, allowFailure: true });
  return {
    hasRepo,
    unpushed: st.branch.ahead > 0 || (!st.branch.upstream && st.hasCommits),
    dirty: st.staged.length + st.unstaged.length + st.untracked.length + st.conflicts.length > 0,
    stashes: stash.stdout.split("\n").filter(Boolean).length,
  };
}

/** Non-blocking warnings about work that would be lost from the vault (REQ-8.0.2, 8.0.8). */
function warnings(abs: string): PreflightCheck[] {
  const make = (id: string, title: string, bad: (f: Awaited<ReturnType<typeof nestedFacts>>) => boolean, message: string): PreflightCheck => ({
    id, title, blocking: false,
    async run(ctx) {
      const f = await nestedFacts(ctx, abs);
      return bad(f) ? { ok: false, message } : { ok: true };
    },
  });
  return [
    make("unpushed", "Everything committed is also on the remote", (f) => f.unpushed, "Some commits in this folder are not on its remote. Push them first, or accept that this history leaves the vault."),
    make("uncommitted", "No uncommitted changes in the folder's repository", (f) => f.dirty, "This folder's repository has uncommitted changes. Commit them first, or accept that the repository history will not record them."),
    make("stash", "No stashed changes", (f) => f.stashes > 0, "This folder's repository has stashed changes, which are kept only in the repository's own data."),
  ];
}

/** Absolute git directory of a repository (resolves a submodule gitfile). */
async function absGitDir(ctx: PlanContext, abs: string): Promise<string> {
  const r = await ctx.runner.run({ cwd: abs, args: ["rev-parse", "--absolute-git-dir"], target: "nested", readOnly: true });
  return resolve(r.stdout.trim());
}

/** The `.gitmodules` name registered for a path, if any. */
async function submoduleName(ctx: PlanContext, rel: string): Promise<string | undefined> {
  const file = join(ctx.model.repoRoot, ".gitmodules");
  const r = await ctx.runner.run({ cwd: ctx.model.repoRoot, args: ["config", "-f", file, "--null", "--get-regexp", "^submodule\\."], target: "other", readOnly: true, allowFailure: true });
  return parseGitmodules(r.stdout).find((e) => e.path === rel)?.name;
}

/** Small constructor for a step that has no commands of its own to show. */
function step(id: string, title: string, target: PlanStep["target"], effects: string[], run: PlanStep["run"], extra: Partial<PlanStep> = {}): PlanStep {
  return { id, title, target, commands: [], effects, destructive: false, run, ...extra };
}

/**
 * Builds the teardown plan for one folder and outcome (design D9). The plan
 * removes the submodule registration without `submodule deinit`, because
 * deinit empties the working tree and "keep the files" must never do that.
 */
export function planFinish(spec: FinishSpec, ctx: PlanContext): Plan {
  const { folder, outcome } = spec;
  const mode: FolderMode = folder.mode;
  const abs = absFromVault(ctx.model, folder.path);
  const rel = repoRel(ctx.model, folder.path);
  const hasParent = ctx.env.parent.kind !== "none";
  // A subtree keeps its files in the vault history, so keeping them deletes nothing to archive.
  const archiveWanted = spec.archive !== false && outcome !== "stop" && !(mode === "subtree" && outcome !== "remove");
  const label = confirmPhraseFor(folder);
  const preflight: PreflightCheck[] = [gitAvailable()];
  const steps: PlanStep[] = [];
  if (hasParent) preflight.push(noBusyParent());
  if (outcome !== "stop" && mode !== "subtree") preflight.push(...warnings(abs));
  if (outcome === "independent" && mode === "subtree" && !spec.initRepoUrl) {
    preflight.push({ id: "subtree-repo", title: "The folder has a repository of its own", blocking: true, async run(c) {
      const f = await nestedFacts(c, abs);
      return f.hasRepo ? { ok: true } : { ok: false, message: "A subtree has no repository of its own. Give a remote address to create one, or choose another outcome." };
    } });
  }

  if (spec.pushFirst && mode !== "subtree" && outcome !== "stop") {
    steps.push(step("push-first", "Publish unpushed commits", "nested", ["Uploads the folder's commits to its remote."], async (c) => { await new NestedRepo({ runner: c.runner, queue: c.queue }, abs).push(c.signal); }));
  }

  if (archiveWanted) steps.push(archiveStep(abs, label));

  const excludeFile = folder.exclude?.file ?? "info-exclude";
  const excludeLine = folder.exclude?.line ?? excludePattern(rel);
  const dropExcludeLine = (): PlanStep => step("exclude-remove", "Remove the exclusion line", "parent",
    [`Removes ${excludeLine} from ${excludeFile === "info-exclude" ? ".git/info/exclude" : ".gitignore"}.`],
    async (c) => { if (hasParent) await removeLine(await excludeFilePath(c.runner, c.model.repoRoot, excludeFile), excludeLine); });

  /** Registry removal always comes last. */
  const forget = (): PlanStep => step("unregister", "Remove the folder from Git Subfolder", "registry", ["The folder no longer appears in the plugin."], async (c) => { await c.registry.remove(folder.id); });

  if (outcome === "stop") {
    steps.push(forget());
    return { title: "Stop managing this folder", preflight, steps, requiresTypedConfirm: false };
  }

  if (mode === "independent") {
    if (outcome === "independent") throw new UserError("This folder is already independent.");
    steps.push(dropExcludeLine());
    if (outcome === "keep") {
      steps.push(step("delete-git", "Delete the folder's own repository data", "fs", ["Deletes the hidden .git folder. Your files stay. The archive keeps the repository."],
        async () => { await rm(join(abs, ".git"), { recursive: true, force: true }); }, { destructive: true, protects: abs }));
    } else {
      steps.push(step("delete-folder", "Delete the folder", "fs", ["Deletes the folder and everything in it. The archive keeps a copy."],
        async () => { await rm(abs, { recursive: true, force: true }); }, { destructive: true, protects: abs }));
    }
    steps.push(forget());
  }

  if (mode === "subtree") {
    if (outcome === "keep") {
      steps.push(forget());
    } else if (outcome === "remove") {
      steps.push(step("delete-folder", "Delete the folder", "fs", ["Deletes the folder. Its history stays in the vault repository."], async () => { await rm(abs, { recursive: true, force: true }); }, { destructive: true, protects: abs }));
      steps.push(step("untrack", "Remove the folder from the vault index", "parent", [`Runs git rm -r --cached -- ${rel}; the files are already gone.`], async (c) => { await c.guard?.removeFromIndex(rel, rel); }));
      steps.push(forget());
    } else {
      if (spec.initRepoUrl) {
        steps.push(step("nested-init", "Create a repository in the folder", "nested", ["Creates a hidden .git folder and records the remote."], async (c) => {
          await c.runner.run({ cwd: abs, args: ["init", "-q"], target: "nested" });
          await new NestedRepo({ runner: c.runner, queue: c.queue }, abs).addRemote("origin", spec.initRepoUrl!);
        }));
      }
      steps.push(step("exclude-add", "Keep the vault repository away from the folder", "parent", [`Adds ${excludePattern(rel)} to .git/info/exclude.`],
        async (c) => { await addLine(await excludeFilePath(c.runner, c.model.repoRoot, "info-exclude"), excludePattern(rel)); }));
      steps.push(step("untrack", "Stop the vault repository tracking the folder", "parent", [`Runs git rm -r --cached -- ${rel}; files stay on disk and the vault history keeps them.`], async (c) => { await c.guard?.removeFromIndex(rel, rel); }));
      steps.push(step("register-independent", "Switch the folder to independent mode", "registry", ["The plugin lists the folder as independent."], async (c) => {
        await c.registry.update(folder.id, { mode: "independent", subtree: undefined, exclude: { file: "info-exclude", line: excludePattern(rel) } });
      }));
    }
    return { title: finishTitle(outcome), preflight, steps, requiresTypedConfirm: outcome === "remove", confirmPhrase: label, archiveDeclined: spec.archive === false };
  }

  if (mode === "submodule") {
    // Facts the later steps share, read once before anything changes.
    const memo: { name?: string; gitDir?: string } = {};
    steps.push(step("read-facts", "Read the submodule's registration", "nested", ["Reads where Git keeps this submodule's data. Nothing changes."], async (c) => {
      memo.name = await submoduleName(c, rel);
      memo.gitDir = await absGitDir(c, abs);
    }));
    steps.push(step("untrack", "Remove the pointer from the vault index", "parent", [`Runs git rm --cached -- ${rel}. Files stay on disk.`], async (c) => { await c.guard?.removeFromIndex(rel, rel); }));
    steps.push(step("gitmodules", "Remove the .gitmodules entry", "parent", ["Removes this folder's section from .gitmodules, and the file when nothing else is in it."], async (c) => {
      const file = join(c.model.repoRoot, ".gitmodules");
      if (!memo.name) return;
      await c.runner.run({ cwd: c.model.repoRoot, args: ["config", "-f", file, "--remove-section", `submodule.${memo.name}`], target: "other" });
      const left = (await readFile(file, "utf8")).trim();
      if (left === "") await unlink(file);
    }));
    steps.push(step("local-config", "Remove the submodule from the vault's own settings", "parent", ["Removes the submodule section from .git/config."], async (c) => {
      if (!memo.name) return;
      const gitConfig = join(c.model.repoRoot, ".git", "config");
      await c.runner.run({ cwd: c.model.repoRoot, args: ["config", "-f", gitConfig, "--remove-section", `submodule.${memo.name}`], target: "other", allowFailure: true });
    }));
    if (outcome === "independent") {
      steps.push(step("standalone", "Give the folder its own repository again", "fs", ["Copies the submodule's Git data into the folder as a normal .git folder."], async () => {
        if (!memo.gitDir) throw new Error("The submodule's Git data was not found.");
        await rm(join(abs, ".git"), { force: true });
        await cp(memo.gitDir, join(abs, ".git"), { recursive: true });
      }, { destructive: true, protects: abs }));
      steps.push(step("standalone-config", "Detach the repository from the vault", "fs", ["Removes the setting that tied the repository to the vault's data."], async (c) => {
        await c.runner.run({ cwd: c.model.vaultAbs, args: ["config", "-f", join(abs, ".git", "config"), "--unset", "core.worktree"], target: "other", allowFailure: true });
      }));
      steps.push(step("exclude-add", "Keep the vault repository away from the folder", "parent", [`Adds ${excludePattern(rel)} to .git/info/exclude.`],
        async (c) => { await addLine(await excludeFilePath(c.runner, c.model.repoRoot, "info-exclude"), excludePattern(rel)); }));
    } else {
      steps.push(step("delete-git", "Delete the folder's repository link", "fs", ["Deletes the .git file inside the folder. The archive keeps the repository."], async () => { await rm(join(abs, ".git"), { force: true }); }, { destructive: true, protects: abs }));
    }
    steps.push(step("delete-modules", "Delete the submodule's data in the vault repository", "fs", ["Deletes the matching folder under .git/modules. The archive keeps the repository."], async (c) => {
      if (!memo.gitDir) return;
      const modules = join(c.model.repoRoot, ".git", "modules") + sep;
      if (!resolve(memo.gitDir).startsWith(resolve(modules))) return;
      await rm(memo.gitDir, { recursive: true, force: true });
    }, { destructive: true, protects: abs }));
    if (outcome === "remove") {
      steps.push(step("delete-folder", "Delete the folder", "fs", ["Deletes the folder and its files. The archive keeps a copy."], async () => { await rm(abs, { recursive: true, force: true }); }, { destructive: true, protects: abs }));
    }
    if (spec.commitParent && outcome !== "independent") {
      steps.push(step("commit-parent", "Commit the removal in the vault repository", "parent", [`Makes one commit containing only ${rel} and .gitmodules.`, "The folder is set aside for a moment so Git records its removal rather than its files, then put straight back."], async (c) => {
        // Include .gitmodules whenever the last commit has it, whether it was edited or deleted.
        const gitmodules = (await c.guard!.readQuery(["ls-tree", "--name-only", "HEAD", "--", ".gitmodules"])).stdout.trim() !== "";
        const aside = `${abs}.git-subfolder-aside`;
        const present = await stat(abs).then(() => true, () => false);
        if (present) await rename(abs, aside);
        try {
          await c.guard!.commitPaths(rel, `Remove submodule ${folder.path}`, [rel], gitmodules ? [".gitmodules"] : []);
        } finally {
          if (present) await rename(aside, abs);
        }
      }));
    }
    if (outcome === "independent") {
      steps.push(step("register-independent", "Switch the folder to independent mode", "registry", ["The plugin lists the folder as independent."], async (c) => {
        await c.registry.update(folder.id, { mode: "independent", exclude: { file: "info-exclude", line: excludePattern(rel) } });
      }));
    } else steps.push(forget());
  }

  return { title: finishTitle(outcome), preflight, steps, requiresTypedConfirm: outcome === "remove", confirmPhrase: label, archiveDeclined: spec.archive === false };
}

/** Plan title per outcome. */
function finishTitle(outcome: FinishOutcome): string {
  return outcome === "keep" ? "Finish and keep the files" : outcome === "remove" ? "Finish and remove the folder" : outcome === "independent" ? "Keep the files and the repository, independent" : "Stop managing this folder";
}
