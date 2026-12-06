import { redact } from "../git/log";
import type { RunResult, ToolOptions } from "../git/runner";
import { ToolError } from "../git/runner";
import type { PluginSettings } from "../settings";
import { HttpError, type HttpOptions, type HttpResult } from "./http";
import { pullUrlFor, type ParsedRemote } from "./remoteLinks";

/**
 * Open pull requests for a folder's remote (TASK-10). GitHub (including a
 * listed GitHub Enterprise server) is read through the GitHub CLI, using the
 * user's own `gh` login. Forgejo is read through its API, with a token the user
 * keeps in Obsidian's secret storage. Everything that comes back is untrusted
 * text: it is kept as plain strings, and every link is built here from the
 * pull request's number, never taken from the answer.
 */

/** One open pull request. */
export interface PullRequest {
  number: number;
  title: string;
  author: string;
  /** The source branch. */
  branch: string;
  draft: boolean;
  /** Where it is on the remote's web site, built from the remote and the number. */
  url?: string;
}

/** What the view shows for a folder's pull requests. */
export type PullRequestState =
  | { kind: "ok"; items: PullRequest[] }
  | { kind: "not-installed" }
  | { kind: "not-logged-in" }
  | { kind: "needs-token" }
  | { kind: "bad-token" }
  | { kind: "unsupported-host" }
  | { kind: "error"; message: string };

/** What the lookup needs from the outside, so tests can replace all of it. */
export interface PullRequestDeps {
  runTool(exe: string, args: readonly string[], options?: ToolOptions): Promise<RunResult>;
  httpGet(url: string, options?: HttpOptions): Promise<HttpResult>;
  /** Reads a secret by name from Obsidian's secret storage. */
  getSecret(id: string): string | null;
  settings: Pick<PluginSettings, "ghPath">;
}

/** The most pull requests listed. */
const LIMIT = 20;

/** Keeps a value only if it is a string, cut to a sensible length. */
function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.slice(0, max) : "";
}

/** True for a plain object. */
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Parses JSON, returning `undefined` for anything that is not valid JSON. */
function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** First non-empty line of some text, with credentials in addresses removed. */
function firstLine(s: string): string {
  return redact((s.split("\n").find((l) => l.trim()) ?? "").trim()).slice(0, 200);
}

/**
 * Lists open pull requests.
 * @param remote The folder's remote, or `undefined` when its server is not known.
 * @param deps Tool runner, HTTP client and secret reader.
 * @param signal Cancels the lookup.
 */
export async function listPullRequests(remote: ParsedRemote | undefined, deps: PullRequestDeps, signal?: AbortSignal): Promise<PullRequestState> {
  if (!remote) return { kind: "unsupported-host" };
  if (remote.kind === "github") return listWithGh(remote, deps, signal);
  if (remote.kind === "forgejo") return listFromForgejo(remote, deps, signal);
  return { kind: "unsupported-host" };
}

/** Maps rows with a `number` and `title` into pull requests, building each link from the number. */
function toPullRequests(remote: ParsedRemote, rows: unknown[], pick: (r: Record<string, unknown>) => { author: unknown; branch: unknown; draft: unknown }): PullRequest[] {
  const out: PullRequest[] = [];
  for (const r of rows) {
    if (!isObject(r) || !Number.isInteger(r.number) || (r.number as number) < 1) continue;
    const number = r.number as number;
    const p = pick(r);
    out.push({ number, title: text(r.title, 300), author: text(p.author, 100), branch: text(p.branch, 200), draft: p.draft === true, url: pullUrlFor(remote, number) });
    if (out.length >= LIMIT) break;
  }
  return out;
}

/** GitHub: `gh pr list`, scoped to this repository with `--repo`. */
async function listWithGh(remote: ParsedRemote, deps: PullRequestDeps, signal?: AbortSignal): Promise<PullRequestState> {
  // gh wants HOST/OWNER/REPO for any server other than github.com.
  const repo = remote.host === "github.com" ? remote.path : `${remote.host}/${remote.path}`;
  const args = ["pr", "list", "--repo", repo, "--state", "open", "--limit", String(LIMIT), "--json", "number,title,author,isDraft,headRefName"];
  const logArgs = args.map((a) => (a === repo ? "<repo>" : a));
  let r: RunResult;
  try {
    r = await deps.runTool(deps.settings.ghPath || "gh", args, { signal, logArgs });
  } catch (e) {
    if (e instanceof ToolError) {
      if (e.kind === "NotFound") return { kind: "not-installed" };
      return { kind: "error", message: e.message };
    }
    throw e;
  }
  if (r.code !== 0) {
    const err = r.stderr + r.stdout;
    if (/gh auth login|not logged in|authentication|GH_TOKEN|HTTP 401/i.test(err)) return { kind: "not-logged-in" };
    return { kind: "error", message: firstLine(r.stderr || r.stdout) || "gh could not list pull requests." };
  }
  const rows = parseJson(r.stdout);
  if (!Array.isArray(rows)) return { kind: "error", message: "gh gave an answer the plugin does not understand." };
  return { kind: "ok", items: toPullRequests(remote, rows, (x) => ({ author: isObject(x.author) ? x.author.login : undefined, branch: x.headRefName, draft: x.isDraft })) };
}

/** Forgejo: its API, with the user's token when one is set. Public repositories need none. */
async function listFromForgejo(remote: ParsedRemote, deps: PullRequestDeps, signal?: AbortSignal): Promise<PullRequestState> {
  const token = remote.tokenSecretId ? deps.getSecret(remote.tokenSecretId) ?? undefined : undefined;
  const [owner, repo] = remote.path.split("/");
  const url = `${remote.webBase}/api/v1/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(repo!)}/pulls?state=open&limit=${LIMIT}`;
  let res: HttpResult;
  try {
    res = await deps.httpGet(url, { token, signal });
  } catch (e) {
    if (e instanceof HttpError) return { kind: "error", message: e.message };
    throw e;
  }
  // A private repository answers "not found" to someone who cannot see it.
  if (res.status === 401 || res.status === 403) return token ? { kind: "bad-token" } : { kind: "needs-token" };
  if (res.status === 404) return token ? { kind: "bad-token" } : { kind: "needs-token" };
  if (res.status !== 200) return { kind: "error", message: `The server answered ${res.status}.` };
  const rows = parseJson(res.body);
  if (!Array.isArray(rows)) return { kind: "error", message: "The server gave an answer the plugin does not understand." };
  return {
    kind: "ok",
    items: toPullRequests(remote, rows, (x) => ({
      author: isObject(x.user) ? x.user.login : undefined,
      branch: isObject(x.head) ? x.head.ref : undefined,
      draft: x.draft === true || (typeof x.title === "string" && /^\s*(\[WIP\]|WIP:|Draft:)/i.test(x.title)),
    })),
  };
}

/**
 * One plain sentence for a state that is not a list of pull requests, saying
 * what is wrong and what to do. Written here, away from the view, so every
 * state's wording is tested.
 * @param state What the lookup found.
 * @param remote The folder's remote, to tell an unlisted server from one that has no pull request support.
 * @returns `undefined` for a successful lookup, which the view draws as a list.
 */
export function describePullRequestState(state: PullRequestState, remote: ParsedRemote | undefined): string | undefined {
  switch (state.kind) {
    case "ok": return undefined;
    case "not-installed": return "The GitHub CLI (gh) was not found. Install it, or set its path in the plugin's settings, then press Refresh.";
    case "not-logged-in": return "The GitHub CLI is not signed in. Run gh auth login in a terminal, then press Refresh.";
    case "needs-token": return "This server needs an access token to list pull requests. Add one under Self-hosted servers in the plugin's settings, then press Refresh.";
    case "bad-token": return "The server did not accept the token. Check that the secret chosen in the plugin's settings holds a token that can read this repository.";
    case "unsupported-host":
      return remote ? "Pull requests are listed for GitHub and Forgejo only." : "This server is not listed in the plugin's settings, so its pull requests cannot be listed.";
    case "error": return state.message;
  }
}
