import type { LatestCommits } from "./repo";
import { commitUrlFor } from "./remoteLinks";
import type { RemoteInfo } from "./store";

/**
 * Works out the two "latest commit" rows the view shows (TASK-13): what this
 * folder has, and what the remote has. It decides which hashes can be links
 * and what each row should say about itself, so the view only has to draw it.
 */

/** One row of the latest-commit area. */
export interface LatestRow {
  /** Which commit this row is about. */
  which: "yours" | "remote";
  label: string;
  sha: string;
  shortSha: string;
  /** Address of the commit's page on the remote; absent when there is no page to link to. */
  href?: string;
  /** Commit message's first line; empty when it is not known. */
  subject: string;
  /** Unix seconds; 0 when not known. */
  time: number;
  /** A short remark about the row, such as "not pushed". */
  note?: string;
  /** What the hash's tooltip says when it is not a link. */
  why?: string;
}

/**
 * @param links The folder's remote, if it has one.
 * @param latest The folder's current commit and the remote's latest.
 * @param isSubtree A subtree has no repository of its own: only the last remote commit it saw is known.
 */
export function latestRows(links: RemoteInfo | undefined, latest: LatestCommits | undefined, isSubtree: boolean): LatestRow[] {
  const rows: LatestRow[] = [];
  const parsed = links?.parsed;
  if (latest?.local && !isSubtree) {
    const c = latest.local;
    rows.push({
      which: "yours", label: "Yours", sha: c.sha, shortSha: c.shortSha, subject: c.subject, time: c.time,
      href: parsed && c.pushed ? commitUrlFor(parsed, c.sha) : undefined,
      note: links && !c.pushed ? "not pushed" : undefined,
      why: !links ? "This folder has no remote." : !c.pushed ? "Not pushed yet, so the remote has no page for it." : !parsed ? "This server is not listed, so there is no link." : undefined,
    });
  }
  if (latest?.remote) {
    const c = latest.remote;
    rows.push({
      which: "remote", label: "Remote", sha: c.sha, shortSha: c.shortSha, subject: c.subject, time: c.time,
      href: parsed ? commitUrlFor(parsed, c.sha) : undefined,
      note: isSubtree ? "as of your last sync" : undefined,
      why: parsed ? undefined : "This server is not listed, so there is no link.",
    });
  }
  return rows;
}
