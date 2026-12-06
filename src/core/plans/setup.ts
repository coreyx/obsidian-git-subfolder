import { existsSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { UserError } from "../../git/errors";
import { ParentGuard } from "../../git/guard";
import type { FolderMode, SubtreeRecord } from "../../settings";
import { addLine, excludeFilePath, excludePattern, type ExcludeFile } from "../exclude";
import { absFromVault, repoRel } from "../paths";
import type { Plan, PlanContext, PlanStep, PreflightCheck } from "../plan";
import { NestedRepo } from "../repo";
import { normalizeSparsePaths, sparsePatterns } from "../sparse";
import { archiveStep, emptyOrMissing, gitAvailable, noBusyParent, remoteReachable, subtreeAvailable } from "./common";

/** Where the folder's repository comes from. */
export type SetupSource = "new" | "existing" | "url" | "adopt";

/** What the user chose in the setup wizard. */
export interface SetupSpec {
  mode: FolderMode;
  source: SetupSource;
  /** Vault-relative folder. */
  path: string;
  /** Remote address: required for submodule and subtree, and for source `url`; optional otherwise. */
  url?: string;
  /** Branch to track. Defaults to the remote's default branch, then `main`. */
  branch?: string;
  /** Subtree only: squash the remote's history into one commit. */
  squash?: boolean;
  /** New repository: make an initial commit of the files already there. */
  initialCommit?: boolean;
  /** New submodule: publish the first commit to the remote. */
  pushFirst?: boolean;
  /** Create the vault repository when there is none (REQ-1.0.5). */
  initParent?: boolean;
  /** The user confirmed removing a tracked folder from the vault index (files stay). */
  removeFromIndex?: boolean;
  /** Independent mode: which file holds the exclude line. */
  excludeFile?: ExcludeFile;
  /** Submodule: also commit `.gitmodules` and the pointer in the vault repository. */
  commitParent?: boolean;
  /**
   * Include only part of the remote repository (Independent mode, from a remote address).
   * `paths` are folders and files; `partial` skips downloading other files' contents;
   * `specdevship` adds the SpecDevShip folders.
   */
  sparse?: { paths: string[]; partial: boolean; specdevship: boolean };
  /** The folder is already listed in the plugin: update that entry instead of adding one. */
  existingId?: string;
}

/** Facts read from the disk and Git before planning, so the planner itself stays pure. */
export interface SetupFacts {
  folderExists: boolean;
  /** The vault repository records the folder as a submodule pointer. */
  gitlink?: boolean;
  folderEmpty: boolean;
  hasNestedRepo: boolean;
  /** Vault repository tracks files under the folder. */
  trackedInParent: boolean;
  /** An ignore rule already hides the folder: the rule text, if so. */
  ignoredBy?: string;
  originUrl?: string;
  /** Branch of the nested repository, or the remote's default branch for a URL source. */
  defaultBranch?: string;
}

/** Reads the facts {@link planSetup} needs. */
export async function gatherSetupFacts(ctx: PlanContext, spec: SetupSpec): Promise<SetupFacts> {
  const abs = absFromVault(ctx.model, spec.path);
  const rel = repoRel(ctx.model, spec.path);
  let entries: string[] = [];
  let folderExists = true;
  try {
    entries = await readdir(abs);
  } catch {
    folderExists = false;
  }
  const hasNestedRepo = entries.includes(".git");
  const facts: SetupFacts = { folderExists, folderEmpty: entries.length === 0, hasNestedRepo, trackedInParent: false };
  if (ctx.guard) {
    const tracked = await ctx.guard.readQuery(["ls-files", "-z", "--", rel], { allowFailure: true });
    facts.trackedInParent = tracked.stdout.length > 0;
    const staged = await ctx.guard.readQuery(["ls-files", "--stage", "-z", "--", rel], { allowFailure: true });
    facts.gitlink = staged.stdout.startsWith("160000");
    const ign = await ctx.guard.readQuery(["check-ignore", "-v", "--", rel], { allowFailure: true });
    if (ign.code === 0 && ign.stdout.trim()) facts.ignoredBy = ign.stdout.trim().split("\t")[0];
  }
  if (hasNestedRepo) {
    const nested = new NestedRepo({ runner: ctx.runner, queue: ctx.queue }, abs);
    const remotes = await nested.remotes();
    if (remotes.includes("origin")) facts.originUrl = await nested.remoteUrl("origin");
    facts.defaultBranch = (await nested.status()).branch.head ?? undefined;
  }
  if (spec.source === "url" && spec.url) {
    const r = await ctx.runner.run({ cwd: ctx.model.vaultAbs, args: ["ls-remote", "--symref", spec.url, "HEAD"], target: "other", timeoutMs: 20000, allowFailure: true });
    const m = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(r.stdout);
    if (m) facts.defaultBranch = m[1];
  }
  return facts;
}

/** A guard that exists only once the vault repository does. */
function needGuard(ctx: PlanContext): ParentGuard {
  if (!ctx.guard) throw new Error("The vault repository is not available.");
  return ctx.guard;
}

/** Nested-repository helper bound to the folder. */
function nestedOf(ctx: PlanContext, abs: string): NestedRepo {
  return new NestedRepo({ runner: ctx.runner, queue: ctx.queue }, abs);
}

/** A step that runs one command with `git` in `cwd`, shown on the plan screen. */
function gitStep(id: string, title: string, target: PlanStep["target"], cwdOf: (c: PlanContext) => string, args: string[], effects: string[]): PlanStep {
  return {
    id, title, target, commands: [`git ${args.join(" ")}`], effects, destructive: false,
    async run(ctx) {
      await ctx.runner.run({ cwd: cwdOf(ctx), args, target: target === "parent" ? "parent" : "nested", timeoutMs: null });
    },
  };
}

/** Checks that make a partial folder safe to attempt. */
function sparsePreflight(spec: SetupSpec, facts: SetupFacts, ctx: PlanContext): PreflightCheck[] {
  const sparse = spec.sparse!;
  const block = (id: string, title: string, message: string): PreflightCheck => ({ id, title, blocking: true, run: async () => ({ ok: false, message }) });
  const checks: PreflightCheck[] = [];
  if (spec.mode !== "independent" || spec.source !== "url") {
    checks.push(block("sparse-allowed", "A partial folder is Independent and comes from a remote address", "Including only part of a repository works for an Independent folder cloned from a remote address."));
  }
  const m = /^(\d+)\.(\d+)/.exec(ctx.env.git.version ?? "");
  if (m && (Number(m[1]) < 2 || (Number(m[1]) === 2 && Number(m[2]) < 25))) {
    checks.push(block("sparse-git", "Git supports sparse checkout", "Including only part of a repository needs Git 2.25 or newer."));
  }
  const parsed = normalizeSparsePaths(sparse.paths.join("\n"));
  if (parsed.problems.length > 0) checks.push(block("sparse-paths", "The folders and files are valid", parsed.problems.join(" ")));
  if (parsed.paths.length === 0 && !sparse.specdevship) checks.push(block("sparse-some", "At least one folder or file is chosen", "Choose at least one folder or file to include."));
  if (facts.folderExists && !facts.folderEmpty) checks.push(block("sparse-empty", "The folder is empty or missing", "A partial folder is cloned into a new, empty folder. Choose another folder or empty this one."));
  return checks;
}

/** Clones with nothing checked out, chooses what to include, then checks out the branch. */
function sparseCloneStep(spec: SetupSpec, sparse: NonNullable<SetupSpec["sparse"]>, url: string, abs: string, branch: string): PlanStep {
  const patterns = sparsePatterns(normalizeSparsePaths(sparse.paths.join("\n")).paths, sparse.specdevship);
  const named = normalizeSparsePaths(sparse.paths.join("\n")).paths;
  const cloneArgs = (filter: boolean): string[] => ["clone", "-q", "--no-checkout", ...(filter ? ["--filter=blob:none"] : []), ...(spec.branch ? ["-b", spec.branch] : []), url, abs];
  return {
    id: "clone", title: "Clone only the chosen folders and files", target: "nested",
    commands: [`git clone --no-checkout${sparse.partial ? " --filter=blob:none" : ""} ${url} ${spec.path}`, `git sparse-checkout set --no-cone ${patterns.join(" ")}`, `git checkout ${branch}`],
    effects: [
      `Downloads the repository's history, but writes only ${patterns.join(", ")} into the folder.`,
      ...(sparse.partial ? ["Skips downloading the contents of files outside them when the server allows it."] : []),
    ],
    destructive: false,
    async run(c) {
      await mkdir(abs, { recursive: true });
      try {
        await c.runner.run({ cwd: c.model.vaultAbs, args: cloneArgs(sparse.partial), target: "nested", timeoutMs: null });
      } catch (e) {
        if (!sparse.partial) throw e;
        // The server may not support skipping file contents; a plain clone still works.
        for (const name of await readdir(abs)) await rm(join(abs, name), { recursive: true, force: true });
        await c.runner.run({ cwd: c.model.vaultAbs, args: cloneArgs(false), target: "nested", timeoutMs: null });
      }
      await c.runner.run({ cwd: abs, args: ["sparse-checkout", "set", "--no-cone", ...patterns], target: "nested" });
      await c.runner.run({ cwd: abs, args: ["checkout", "-q", branch], target: "nested", timeoutMs: null });
      const missing = named.filter((p) => !existsSync(join(abs, p)));
      if (named.length > 0 && missing.length === named.length) {
        throw new UserError(`None of ${missing.join(", ")} exists in the remote's ${branch} branch, so the folder is empty. Check the names and the branch.`);
      }
    },
  };
}

/**
 * Builds the setup plan for one mode and source (design D7). The result lists
 * every command and file effect so the wizard can show it before anything runs.
 */
export function planSetup(spec: SetupSpec, facts: SetupFacts, ctx: PlanContext): Plan {
  const abs = absFromVault(ctx.model, spec.path);
  const rel = repoRel(ctx.model, spec.path);
  const noParent = ctx.env.parent.kind === "none";
  const branch = spec.branch ?? facts.defaultBranch ?? "main";
  const url = spec.url ?? facts.originUrl;
  const steps: PlanStep[] = [];
  const preflight: PreflightCheck[] = [gitAvailable()];
  const queue = steps;

  if (noParent) {
    if (!spec.initParent) {
      preflight.push({ id: "parent-present", title: "The vault has a Git repository", blocking: true, run: async () => ({ ok: false, message: "The vault is not a Git repository yet. Choose to initialize one, or use the folder on its own." }) });
    } else {
      queue.push({
        id: "init-parent", title: "Create a Git repository for the vault", target: "parent", commands: ["git init"],
        effects: ["Creates a repository in the vault folder. No files are added or committed."], destructive: false,
        async run(c) {
          await c.runner.run({ cwd: c.model.vaultAbs, args: ["init", "-q"], target: "parent" });
          c.model = { vaultAbs: c.model.vaultAbs, repoRoot: c.model.vaultAbs, offset: "" };
          c.guard = new ParentGuard({ runner: c.runner, queue: c.queue, repoRoot: c.model.repoRoot });
        },
      });
    }
  } else {
    preflight.push(noBusyParent());
  }

  if (spec.mode !== "independent" && !url) {
    preflight.push({ id: "url", title: "A remote address is given", blocking: true, run: async () => ({ ok: false, message: spec.mode === "submodule" ? "A submodule needs a remote address; Git cannot register one without it." : "A subtree needs a remote address to pull from and push to." }) });
  }
  if (url) preflight.push(remoteReachable(url));

  // An ignore rule hides the folder: harmless for independent mode, fatal for the others (REQ-7.0.13).
  if (facts.ignoredBy && spec.mode !== "independent") {
    preflight.push({ id: "ignored", title: "No ignore rule hides the folder", blocking: true, run: async () => ({ ok: false, message: `An ignore rule hides this folder (${facts.ignoredBy}). Remove that rule first, or choose independent mode.` }) });
  }
  if (spec.source === "existing" && !facts.hasNestedRepo) {
    preflight.push({ id: "repo-exists", title: "The folder contains a repository", blocking: true, run: async () => ({ ok: false, message: "This folder has no Git repository. Choose “New repository” instead." }) });
  }
  if (spec.source === "new" && facts.hasNestedRepo) {
    preflight.push({ id: "no-repo-yet", title: "The folder has no repository yet", blocking: true, run: async () => ({ ok: false, message: "This folder already has a Git repository. Choose “Existing repository”." }) });
  }

  if (spec.source === "adopt") return planAdopt(spec, facts, branch, url);
  if (spec.sparse) preflight.push(...sparsePreflight(spec, facts, ctx));

  const registerStep = (extra: { subtree?: SubtreeRecord } = {}, exclude?: { file: ExcludeFile; line: string }): PlanStep => ({
    id: "register", title: "Add the folder to Git Subfolder", target: "registry", commands: [], effects: ["Lists the folder in the plugin so it appears in the view."], destructive: false,
    async run(c) {
      const id = spec.existingId ?? (await c.registry.add(spec.path, spec.mode, extra)).id;
      await c.registry.update(id, { mode: spec.mode, ...extra, ...(exclude ? { exclude } : {}) });
    },
  });

  if (spec.mode === "independent") {
    const file: ExcludeFile = spec.excludeFile ?? "info-exclude";
    const line = excludePattern(rel);
    if (facts.trackedInParent) {
      if (!spec.removeFromIndex) {
        preflight.push({ id: "tracked", title: "The vault is not already tracking these files", blocking: true, run: async () => ({ ok: false, message: "The vault repository already tracks files in this folder. Confirm removing them from its index (the files stay on disk), or finish another way." }) });
      }
    }
    if (spec.source === "url" && spec.sparse && url) {
      steps.push(sparseCloneStep(spec, spec.sparse, url, abs, branch));
      preflight.push(emptyOrMissing(abs));
    } else if (spec.source === "url") {
      if (facts.folderExists && !facts.folderEmpty) {
        steps.push(
          gitStep("nested-init", "Create a repository in the folder", "nested", () => abs, ["init", "-q", "-b", branch], ["Creates a hidden .git folder; no files change."]),
          gitStep("remote", "Add the remote", "nested", () => abs, ["remote", "add", "origin", url!], ["Records the remote address."]),
          gitStep("fetch", "Download the remote's history", "nested", () => abs, ["fetch", "origin"], ["Downloads commits; does not touch your files."]),
          gitStep("reset", "Line up with the remote without touching files", "nested", () => abs, ["reset", "-q", "--mixed", `origin/${branch}`], ["Your files stay exactly as they are; differences from the remote show up as changes."]),
        );
      } else {
        steps.push({
          id: "clone", title: "Clone the repository into the folder", target: "nested", commands: [`git clone ${url} ${spec.path}`],
          effects: ["Downloads the repository into the folder."], destructive: false,
          async run(c) {
            await mkdir(abs, { recursive: true });
            await c.runner.run({ cwd: c.model.vaultAbs, args: ["clone", "-q", url!, abs], target: "nested", timeoutMs: null });
          },
        });
        preflight.push(emptyOrMissing(abs));
      }
    } else if (spec.source === "new") {
      steps.push({
        id: "nested-init", title: "Create a repository in the folder", target: "nested", commands: ["git init", ...(spec.initialCommit ? ["git add -A", "git commit"] : [])],
        effects: ["Creates a hidden .git folder.", ...(spec.initialCommit ? ["Commits the files already in the folder, inside the folder's own repository."] : [])], destructive: false,
        async run(c) {
          await mkdir(abs, { recursive: true });
          await c.runner.run({ cwd: abs, args: ["init", "-q", "-b", branch], target: "nested" });
          if (spec.initialCommit) {
            const repo = nestedOf(c, abs);
            await repo.stageAll();
            await repo.commit("Initial commit");
          }
        },
      });
      if (url) steps.push(gitStep("remote", "Add the remote", "nested", () => abs, ["remote", "add", "origin", url], ["Records the remote address."]));
    }
    if (facts.trackedInParent && spec.removeFromIndex) {
      steps.push({
        id: "untrack", title: "Stop the vault repository tracking this folder", target: "parent", commands: [`git rm -r --cached -- ${rel}`],
        effects: ["Removes the folder from the vault repository's index only. Your files stay on disk; the next backup records them as deleted from the vault history."], destructive: false,
        async run(c) { await needGuard(c).removeFromIndex(rel, rel); },
      });
    }
    if (facts.ignoredBy) {
      queue.push({ id: "exclude-skip", title: "Folder is already ignored", target: "plugin", commands: [], effects: [`The rule ${facts.ignoredBy} already keeps the vault repository away from this folder, so nothing is added.`], destructive: false, async run() { /* nothing to do */ } });
    } else {
      queue.push({
        id: "exclude", title: "Keep the vault repository away from the folder", target: "parent",
        commands: [], effects: [`Adds the line ${line} to ${file === "info-exclude" ? ".git/info/exclude (local to this computer)" : ".gitignore (shared)"}.`], destructive: false,
        async run(c) { await addLine(await excludeFilePath(c.runner, c.model.repoRoot, file), line); },
      });
    }
    steps.push(registerStep({}, facts.ignoredBy ? undefined : { file, line }));
    return { title: "Set up as an independent repository", preflight, steps, requiresTypedConfirm: false };
  }

  if (spec.mode === "submodule") {
    if (spec.source === "url") {
      if (facts.folderExists && !facts.folderEmpty) {
        preflight.push({ id: "submodule-empty", title: "The target folder is empty", blocking: true, run: async () => ({ ok: false, message: "The folder already has files. Use independent mode, or choose a different folder." }) });
      }
    } else if (spec.source === "new") {
      steps.push({
        id: "nested-init", title: "Create a repository in the folder", target: "nested", commands: ["git init", "git add -A", "git commit", `git remote add origin ${url ?? ""}`],
        effects: ["Creates the folder's own repository, commits its files, and records the remote."], destructive: false,
        async run(c) {
          await mkdir(abs, { recursive: true });
          await c.runner.run({ cwd: abs, args: ["init", "-q", "-b", branch], target: "nested" });
          const repo = nestedOf(c, abs);
          await repo.stageAll();
          await repo.commit("Initial commit");
          await repo.addRemote("origin", url!);
        },
      });
      if (spec.pushFirst) steps.push({ id: "push-first", title: "Publish the first commit", target: "nested", commands: [`git push -u origin ${branch}`], effects: ["Uploads the folder's history to the remote."], destructive: false, async run(c) { await nestedOf(c, abs).push(c.signal); } });
    } else if (!facts.originUrl) {
      steps.push(gitStep("remote", "Add the remote", "nested", () => abs, ["remote", "add", "origin", url ?? ""], ["Records the remote address."]));
    }
    if (facts.trackedInParent) {
      preflight.push({ id: "tracked", title: "The vault is not already tracking these files", blocking: true, run: async () => ({ ok: false, message: "The vault repository already tracks files in this folder. Use “Finish” on the existing setup first." }) });
    }
    steps.push({
      id: "submodule-add", title: "Register the folder as a submodule", target: "parent", commands: [`git submodule add ${url} ${rel}`, `git submodule absorbgitdirs -- ${rel}`],
      effects: ["Adds .gitmodules and a pointer to the folder's current commit in the vault repository's index.", "Moves the folder's Git data into the vault repository's .git/modules."], destructive: false,
      async run(c) {
        const g = needGuard(c);
        await g.scopedWrite(["submodule", "add", ...(spec.source === "url" ? ["-b", branch] : []), url!, rel], { scope: { folder: rel, extra: [".gitmodules"] }, timeoutMs: null, signal: c.signal });
        await g.scopedWrite(["submodule", "absorbgitdirs", "--", rel], { scope: { folder: rel } });
      },
    });
    if (spec.commitParent) {
      steps.push({
        id: "commit-parent", title: "Commit the submodule in the vault repository", target: "parent", commands: [`git commit --only -- ${rel} .gitmodules`],
        effects: ["Makes one vault commit containing only the submodule pointer and .gitmodules. Other staged files are left alone."], destructive: false,
        async run(c) { await needGuard(c).commitPaths(rel, `Add ${spec.path} as a submodule`, [rel], [".gitmodules"]); },
      });
    }
    steps.push(registerStep());
    return { title: "Set up as a submodule", preflight, steps, requiresTypedConfirm: false };
  }

  // Subtree.
  preflight.push(subtreeAvailable());
  const record: SubtreeRecord = { remote: url ?? "", branch, squash: spec.squash !== false };
  if (spec.source === "new") {
    if (facts.hasNestedRepo) {
      preflight.push({ id: "no-nested", title: "The folder has no repository of its own", blocking: true, run: async () => ({ ok: false, message: "A subtree stores the files in the vault repository, so a folder with its own repository must be set up from “Existing repository”." }) });
    }
    steps.push({
      id: "subtree-stage", title: "Add the folder's files to the vault repository", target: "parent", commands: [`git add -- ${rel}`, `git commit --only -- ${rel}`],
      effects: ["Stages and commits only this folder's files, in the vault repository. Other staged files are left alone."], destructive: false,
      async run(c) {
        const g = needGuard(c);
        await g.stagePaths(rel, [rel]);
        await g.commitPaths(rel, `Add ${spec.path}`, [rel]);
      },
    });
    steps.push(registerStep({ subtree: record }));
    return { title: "Set up as a subtree", preflight, steps, requiresTypedConfirm: false };
  }

  // Existing repository or remote URL: the folder is replaced by a subtree add.
  if (facts.trackedInParent) {
    preflight.push({ id: "tracked", title: "The vault is not already tracking these files", blocking: true, run: async () => ({ ok: false, message: "The vault repository already tracks files in this folder. Use “New repository” to keep them as a subtree." }) });
  }
  preflight.push({
    id: "clean-tree", title: "The vault repository has no uncommitted changes", blocking: true,
    async run(c) {
      if (!c.guard) return { ok: true };
      const r = await c.guard.readQuery(["status", "--porcelain", "-z", "--untracked-files=no"]);
      return r.stdout.length === 0 ? { ok: true } : { ok: false, message: "Git only adds a subtree to a clean vault repository. Commit or discard the changes to tracked files first, for example by running a backup." };
    },
  });
  if (facts.folderExists && !facts.folderEmpty) {
    steps.push(archiveStep(abs, spec.path.split("/").pop() ?? "folder"));
    steps.push({
      id: "move-aside", title: "Move the original folder out of the way", target: "fs", commands: [],
      effects: ["Deletes the original folder; the archive made in the previous step keeps every file and the repository."], destructive: true, protects: abs,
      async run() { await rm(abs, { recursive: true, force: true }); },
    });
  }
  steps.push({
    id: "subtree-add", title: "Add the remote as a subtree", target: "parent",
    commands: [`git subtree add --prefix=${rel} ${url ?? "<archive>"} ${branch}${record.squash ? " --squash" : ""}`],
    effects: ["Downloads the remote branch into the folder and records it in one commit in the vault repository."], destructive: false,
    async run(c) {
      const source = url ?? c.archives.at(-1)?.path;
      if (!source) throw new UserError("There is no remote address and no archive to add from.");
      record.remote = source;
      await needGuard(c).scopedWrite(
        ["subtree", "add", `--prefix=${rel}`, source, branch, ...(record.squash ? ["--squash"] : []), "-m", `Add ${spec.path} as a subtree`],
        { scope: { folder: rel }, timeoutMs: null, signal: c.signal },
      );
    },
  });
  steps.push({ ...registerStep(), async run(c) { await c.registry.add(spec.path, "subtree", { subtree: record }); } });
  return { title: "Set up as a subtree", preflight, steps, requiresTypedConfirm: false };
}

/**
 * Adopt a folder the vault repository already tracks: record it in the plugin
 * and run no Git command that changes anything. A submodule is already
 * registered with Git, so only the plugin's list changes; a subtree is
 * ordinary tracked files, so the plugin also needs the remote and branch
 * that Git does not remember.
 */
function planAdopt(spec: SetupSpec, facts: SetupFacts, branch: string, url: string | undefined): Plan {
  const preflight: PreflightCheck[] = [gitAvailable()];
  if (spec.mode === "independent") {
    preflight.push({ id: "adopt-mode", title: "Adopting applies to submodules and subtrees", blocking: true, run: async () => ({ ok: false, message: "Choose submodule or subtree to adopt an existing folder." }) });
  } else if (spec.mode === "submodule") {
    preflight.push({ id: "is-submodule", title: "The folder is already a submodule", blocking: true, run: async () => (facts.gitlink ? { ok: true } : { ok: false, message: "The vault repository does not record this folder as a submodule." }) });
  } else {
    preflight.push(subtreeAvailable());
    preflight.push({ id: "tracked", title: "The vault repository tracks the folder's files", blocking: true, run: async () => (facts.trackedInParent && !facts.gitlink ? { ok: true } : { ok: false, message: "A subtree's files are ordinary files in the vault repository, and none were found here." }) });
    if (!url) preflight.push({ id: "url", title: "A remote address is given", blocking: true, run: async () => ({ ok: false, message: "Enter the remote this subtree pulls from and pushes to." }) });
    else preflight.push(remoteReachable(url));
  }
  const record: SubtreeRecord | undefined = spec.mode === "subtree" ? { remote: url ?? "", branch, squash: spec.squash !== false } : undefined;
  return {
    title: `Start managing this ${spec.mode}`,
    preflight,
    requiresTypedConfirm: false,
    steps: [{
      id: "register", title: "Add the folder to Git Subfolder", target: "registry", commands: [],
      effects: ["Lists the folder in the plugin. Nothing in the vault repository or the folder changes."], destructive: false,
      async run(c) { await c.registry.add(spec.path, spec.mode, record ? { subtree: record } : {}); },
    }],
  };
}
