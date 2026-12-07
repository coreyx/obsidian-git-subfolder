import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Core } from "../app";
import { UserError } from "../git/errors";
import type { ArchivedProject } from "../settings";
import { archiveFolder } from "./archive";
import { ARCHIVE_START, applyArchiveNote, renderArchiveNote, userTextOf } from "./archiveNote";
import { folderNotePath } from "./openTargets";
import { absFromVault } from "./paths";
import { gatherSetupFacts, planSetup, type SetupSpec } from "./plans/setup";
import { NestedRepo } from "./repo";
import { splitSparse } from "./sparse";
import type { FolderSnapshot } from "./store";

/** What may be done with a folder that is being put away, and what stands in the way. */
export interface ArchiveCheck {
  /** Stopping management and leaving the files is always possible. */
  canKeep: true;
  /** Deleting the files from the vault is possible only when nothing would be lost. */
  canRemove: boolean;
  /** Plain sentences naming what to fix first; empty when `canRemove` is true. */
  problems: string[];
}

/** A repository for a folder's own Git commands. */
function repoFor(core: Core, snap: FolderSnapshot): NestedRepo {
  return new NestedRepo({ runner: core.runner, queue: core.queue }, absFromVault(core.planContext().model, snap.folder.path));
}

/**
 * Decides whether a folder's files can be removed from the vault. Everything the
 * remote does not already have must be absent: uncommitted work, unpushed commits,
 * stashes, and a remote that cannot be reached all stop it, because the copy made
 * on the way out is a backup, not something a restore brings back.
 * @returns the problems found; an empty list means removing is safe.
 */
export async function archiveCheck(core: Core, snap: FolderSnapshot): Promise<ArchiveCheck> {
  const problems: string[] = [];
  const done = (): ArchiveCheck => ({ canKeep: true, canRemove: problems.length === 0, problems });
  if (snap.state.kind !== "independent" || snap.folder.mode !== "independent") {
    problems.push("Only independent folders can be removed from the vault. A submodule or subtree is part of the vault's repository; you can still archive it and keep its files.");
    return done();
  }
  if (snap.busy) problems.push("The folder is busy. Wait for it to finish.");
  if (snap.error) problems.push(`The folder could not be read: ${snap.error}`);
  const st = snap.status;
  if (st) {
    if (st.conflicts.length > 0) problems.push("It has files in conflict. Resolve them first.");
    const changed = st.staged.length + st.unstaged.length + st.untracked.length;
    if (changed > 0) problems.push(`It has ${changed} change${changed === 1 ? "" : "s"} that ${changed === 1 ? "is" : "are"} not committed. Commit or discard ${changed === 1 ? "it" : "them"} first.`);
  }
  if (problems.length > 0) return done();
  try {
    const repo = repoFor(core, snap);
    const remote = await repo.trackedRemote();
    if (!remote) {
      problems.push("It has no remote, so nothing could bring it back. Add a remote and push first.");
      return done();
    }
    const unpublished = await repo.unpublishedCommits();
    if (unpublished > 0) problems.push(`${unpublished} commit${unpublished === 1 ? " is" : "s are"} not on the remote. Push first.`);
    const stashes = await repo.stashCount();
    if (stashes > 0) problems.push(`It has ${stashes} stashed change${stashes === 1 ? "" : "s"}, which would be lost. Apply or drop ${stashes === 1 ? "it" : "them"} first.`);
    if (!(await repo.remoteReachable(remote.name))) problems.push(`The remote (${remote.url}) did not answer, so there is no way to confirm it holds everything. Check your connection and try again.`);
  } catch (e) {
    problems.push(`The folder could not be checked: ${e instanceof Error ? e.message : String(e)}`);
  }
  return done();
}

/**
 * What the archive remembers about a folder: where its remote is and what it
 * had, with no credentials and no local paths.
 */
export function recordOf(snap: FolderSnapshot, removed: boolean, now: Date = new Date()): ArchivedProject {
  const commit = snap.latest?.local ?? snap.latest?.remote;
  const split = snap.sparse ? splitSparse(snap.sparse) : undefined;
  return {
    folder: { ...snap.folder },
    removed,
    ...(snap.links?.url ? { remoteUrl: snap.links.url } : {}),
    ...(snap.status?.branch.head ? { branch: snap.status.branch.head } : {}),
    ...(commit ? { last: { sha: commit.sha, subject: commit.subject, time: commit.time } } : {}),
    ...(split ? { sparse: { paths: split.entries, partial: true, specdevship: split.specdevship } } : {}),
    archivedAt: now.toISOString(),
  };
}

/** The last part of a vault path, used as the note's title. */
function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * Puts a folder away. The plugin stops managing it either way; with `remove` its files also
 * leave the vault, after a copy goes to the backup folder, and a note takes the folder's place.
 * @throws UserError when removal is asked for but something would be lost.
 */
export async function archiveProject(core: Core, snap: FolderSnapshot, remove: boolean, now: Date = new Date()): Promise<ArchivedProject> {
  const model = core.planContext().model;
  const abs = absFromVault(model, snap.folder.path);
  const rec = recordOf(snap, remove, now);
  if (remove) {
    const check = await archiveCheck(core, snap);
    if (!check.canRemove) throw new UserError(check.problems[0] ?? "This folder cannot be removed from the vault.");
    // The copy comes first: if deleting then fails halfway, the files are still safe in the backup.
    await archiveFolder({ runner: core.runner, sourceAbs: abs, label: snap.folder.path.replace(/\//g, "-"), destRoot: core.archiveRoot(), keepOut: [core.host.vaultAbs, model.repoRoot], now: () => now });
    await rm(abs, { recursive: true, force: true });
    await mkdir(abs, { recursive: true });
    await writeFile(join(core.host.vaultAbs, folderNotePath(snap.folder.path)), applyArchiveNote(undefined, renderArchiveNote(rec, core.host.settings), nameOf(snap.folder.path)));
  }
  core.host.settings.archived.push(rec);
  await core.registry.remove(snap.id);
  await core.store.refresh();
  return rec;
}

/**
 * Brings an archived project back. A kept folder is simply listed again. A removed one is
 * cloned again from its remote to the same place (with the same included paths), after its note
 * is cleared away; anything the user wrote in that note is kept in a note beside the project's files.
 * @throws UserError when the project cannot be restored; the archive record stays in place.
 */
export async function restoreProject(core: Core, rec: ArchivedProject): Promise<void> {
  const path = rec.folder.path;
  if (!rec.removed) {
    try {
      await core.registry.restore(rec.folder);
    } catch (e) {
      throw new UserError(e instanceof Error ? e.message : String(e));
    }
  } else {
    if (!rec.remoteUrl) throw new UserError("This project has no remote address on record, so it cannot be cloned again.");
    const abs = absFromVault(core.planContext().model, path);
    const notePath = join(core.host.vaultAbs, folderNotePath(path));
    const present = await readdir(abs).catch(() => undefined);
    const note = nameOf(path) + ".md";
    if (present && present.some((n) => n !== note)) throw new UserError(`The folder ${path} has other files in it now. Move them out of the way, then restore.`);
    const kept = userTextOf(await readFile(notePath, "utf8").catch(() => ""), nameOf(path));
    if (present) await rm(abs, { recursive: true, force: true });
    const spec: SetupSpec = {
      mode: "independent", source: "url", path, url: rec.remoteUrl,
      ...(rec.branch ? { branch: rec.branch } : {}),
      ...(rec.sparse ? { sparse: rec.sparse } : {}),
    };
    const ctx = core.planContext();
    const report = await core.runPlan(planSetup(spec, await gatherSetupFacts(ctx, spec), ctx), ctx, { confirm: async () => true });
    if (report.status !== "done") {
      throw new UserError(report.steps.find((s) => s.status === "failed")?.error ?? report.preflight.find((p) => !p.ok)?.message ?? "Restoring did not finish.");
    }
    const added = core.registry.list().find((f) => f.path === path);
    if (added && rec.folder.ignoreOutbound) await core.registry.update(added.id, { ignoreOutbound: true });
    if (kept) {
      const own = join(core.host.vaultAbs, folderNotePath(path));
      const target = await readFile(own, "utf8").then(() => join(abs, `${nameOf(path)} (archive notes).md`), () => own);
      await writeFile(target, kept + "\n");
    }
  }
  const i = core.host.settings.archived.indexOf(rec);
  if (i >= 0) core.host.settings.archived.splice(i, 1);
  await core.host.save();
  await core.store.refresh();
}

/**
 * Rewrites the generated part of each removed project's note when it no longer matches, for
 * example after the user adds a server so its remote now gets links. Text the user wrote in a
 * note is left alone, and a note that was deleted or never had the markers is not recreated.
 * @returns how many notes were rewritten.
 */
export async function refreshArchiveNotes(core: Core): Promise<number> {
  let changed = 0;
  for (const rec of core.host.settings.archived) {
    if (!rec.removed) continue;
    const file = join(core.host.vaultAbs, folderNotePath(rec.folder.path));
    const current = await readFile(file, "utf8").catch(() => undefined);
    if (current === undefined || !current.includes(ARCHIVE_START)) continue;
    const next = applyArchiveNote(current, renderArchiveNote(rec, core.host.settings), nameOf(rec.folder.path));
    if (next !== current) {
      await writeFile(file, next);
      changed++;
    }
  }
  return changed;
}
