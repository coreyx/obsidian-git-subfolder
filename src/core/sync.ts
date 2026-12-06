import { UserError } from "../git/errors";
import type { PullStrategy } from "../settings";
import type { NestedRepo, PullResult } from "./repo";

/** Result of one Sync press. */
export interface SyncResult {
  pulled?: PullResult;
  /** Commits that were pushed. */
  pushed: number;
  /** Set when sync stopped early; nothing was pushed (REQ-14.0.4). */
  stopped?: "conflict";
  /** One line for the user (REQ-14.0.1). */
  summary: string;
}

/** `1 commit`, `3 commits`. */
function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** Builds the one-line summary shown after a sync. */
export function summarize(pulled: PullResult | undefined, pushed: number, published: boolean): string {
  if (pulled?.outcome === "conflict") {
    return `Pulled with conflicts in ${plural(pulled.conflicts.length, "file")}. Nothing was pushed.`;
  }
  const parts: string[] = [];
  if (pulled && pulled.outcome === "updated") parts.push(`Pulled ${plural(pulled.commits, "commit")} (${plural(pulled.files.length, "file")})`);
  if (pushed > 0) parts.push(`Pushed ${pushed}`);
  else if (published) parts.push("Published the branch");
  return parts.length > 0 ? parts.join(". ") + "." : "Already up to date.";
}

/**
 * Fetch, then pull what is incoming, then push what is outgoing. A pull that
 * ends in conflicts stops here, before any push, so nothing half-merged is
 * published. Never stashes or resets (REQ-14.0.1, 14.0.4).
 */
export async function syncRepo(repo: NestedRepo, strategy: PullStrategy, signal?: AbortSignal): Promise<SyncResult> {
  if ((await repo.remotes()).length === 0) {
    throw new UserError("This folder has no remote yet. Add a remote address first.");
  }
  await repo.fetch(signal);
  let status = await repo.status(signal);
  let pulled: PullResult | undefined;
  if (status.branch.upstream && status.branch.behind > 0) {
    pulled = await repo.pull(strategy, signal);
    if (pulled.outcome === "conflict") {
      return { pulled, pushed: 0, stopped: "conflict", summary: summarize(pulled, 0, false) };
    }
    status = await repo.status(signal);
  }
  if (!status.branch.head) {
    throw new UserError("You are not on a branch, so there is nothing to push. Check out a branch first.");
  }
  let pushed = 0;
  let published = false;
  if (status.branch.upstream ? status.branch.ahead > 0 : status.hasCommits) {
    pushed = (await repo.push(signal)).pushed;
    published = !status.branch.upstream;
  }
  return { pulled, pushed, summary: summarize(pulled, pushed, published) };
}
