import { describe, expect, it } from "vitest";
import { HttpError } from "../src/core/http";
import { describePullRequestState, listPullRequests, type PullRequestDeps, type PullRequestState } from "../src/core/prs";
import type { ParsedRemote } from "../src/core/remoteLinks";
import { ToolError, type RunResult, type ToolOptions } from "../src/git/runner";

const github: ParsedRemote = { kind: "github", host: "github.com", path: "octo/demo", webBase: "https://github.com" };
const forgejo: ParsedRemote = { kind: "forgejo", host: "git.example.com", path: "me/notes", webBase: "https://git.example.com", tokenSecretId: "forge-token" };

interface Calls {
  tool: { exe: string; args: readonly string[]; options?: ToolOptions }[];
  http: { url: string; token?: string }[];
}

/** Dependencies whose answers are scripted by the test. */
function deps(over: { tool?: () => Promise<RunResult>; http?: () => Promise<{ status: number; body: string }>; secret?: string | null; ghPath?: string } = {}) {
  const calls: Calls = { tool: [], http: [] };
  const d: PullRequestDeps = {
    runTool: async (exe, args, options) => {
      calls.tool.push({ exe, args, options });
      return over.tool ? over.tool() : { stdout: "[]", stderr: "", code: 0 };
    },
    httpGet: async (url, options) => {
      calls.http.push({ url, token: options?.token });
      return over.http ? over.http() : { status: 200, body: "[]" };
    },
    getSecret: (id) => (id === "forge-token" ? (over.secret === undefined ? "tok-SECRET" : over.secret) : null),
    settings: { ghPath: over.ghPath ?? "" },
  };
  return { d, calls };
}

const ghRows = JSON.stringify([
  { number: 12, title: "Add the thing", author: { login: "agent-bot" }, isDraft: false, headRefName: "feature/thing" },
  { number: 13, title: "<img src=x onerror=alert(1)> **bold**", author: { login: "someone" }, isDraft: true, headRefName: "wip" },
]);

describe("pull requests from GitHub (TASK-10)", () => {
  it("runs gh for this repository only and lists what it returns", async () => {
    const { d, calls } = deps({ tool: async () => ({ stdout: ghRows, stderr: "", code: 0 }) });
    const r = await listPullRequests(github, d);
    expect(r).toMatchObject({ kind: "ok" });
    if (r.kind !== "ok") return;
    expect(r.items.map((p) => [p.number, p.author, p.branch, p.draft])).toEqual([[12, "agent-bot", "feature/thing", false], [13, "someone", "wip", true]]);
    expect(calls.tool[0]!.exe).toBe("gh");
    expect(calls.tool[0]!.args).toEqual(["pr", "list", "--repo", "octo/demo", "--state", "open", "--limit", "20", "--json", "number,title,author,isDraft,headRefName"]);
    expect(calls.http).toHaveLength(0);
  });

  it("uses a custom gh path, and HOST/OWNER/REPO for an enterprise server", async () => {
    const enterprise: ParsedRemote = { ...github, host: "ghe.example.com", webBase: "https://ghe.example.com" };
    const { d, calls } = deps({ ghPath: "/opt/gh" });
    await listPullRequests(enterprise, d);
    expect(calls.tool[0]!.exe).toBe("/opt/gh");
    expect(calls.tool[0]!.args).toContain("ghe.example.com/octo/demo");
  });

  it("keeps the repository name out of the command log", async () => {
    const { d, calls } = deps();
    await listPullRequests(github, d);
    expect(calls.tool[0]!.options?.logArgs).toContain("<repo>");
    expect(calls.tool[0]!.options?.logArgs).not.toContain("octo/demo");
  });

  it("builds every link itself and keeps hostile text as plain text", async () => {
    const hostile = JSON.stringify([{ number: 5, title: "x", url: "https://evil.example.net/steal", author: { login: "a" }, isDraft: false, headRefName: "b" }]);
    const { d } = deps({ tool: async () => ({ stdout: hostile, stderr: "", code: 0 }) });
    const r = await listPullRequests(github, d);
    if (r.kind !== "ok") throw new Error("expected ok");
    expect(r.items[0]!.url).toBe("https://github.com/octo/demo/pull/5");
    const t = deps({ tool: async () => ({ stdout: ghRows, stderr: "", code: 0 }) });
    const r2 = await listPullRequests(github, t.d);
    if (r2.kind !== "ok") throw new Error("expected ok");
    expect(r2.items[1]!.title).toBe("<img src=x onerror=alert(1)> **bold**");
  });

  it("skips malformed rows, caps the list, and cuts very long text", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ number: i + 1, title: "t".repeat(1000), author: { login: "a" }, isDraft: false, headRefName: "b" }));
    const rows = JSON.stringify([...many, { number: "x", title: "bad" }, 7, null]);
    const r = await listPullRequests(github, deps({ tool: async () => ({ stdout: rows, stderr: "", code: 0 }) }).d);
    if (r.kind !== "ok") throw new Error("expected ok");
    expect(r.items).toHaveLength(20);
    expect(r.items[0]!.title).toHaveLength(300);
    expect((await listPullRequests(github, deps({ tool: async () => ({ stdout: JSON.stringify([{ number: 0, title: "z" }, { title: "no number" }]), stderr: "", code: 0 }) }).d))).toEqual({ kind: "ok", items: [] });
  });

  it("maps each failure to its own state", async () => {
    const fail = (stderr: string, code = 1) => deps({ tool: async () => ({ stdout: "", stderr, code }) }).d;
    expect(await listPullRequests(github, deps({ tool: async () => { throw new ToolError("NotFound", "missing"); } }).d)).toEqual({ kind: "not-installed" });
    expect(await listPullRequests(github, fail("To get started with GitHub CLI, please run:  gh auth login"))).toEqual({ kind: "not-logged-in" });
    expect(await listPullRequests(github, fail("HTTP 401: Bad credentials"))).toEqual({ kind: "not-logged-in" });
    expect(await listPullRequests(github, fail("GraphQL: Could not resolve to a Repository with the name 'octo/demo'.\nmore"))).toEqual({ kind: "error", message: "GraphQL: Could not resolve to a Repository with the name 'octo/demo'." });
    expect(await listPullRequests(github, deps({ tool: async () => ({ stdout: "not json", stderr: "", code: 0 }) }).d)).toMatchObject({ kind: "error" });
    expect(await listPullRequests(github, deps({ tool: async () => { throw new ToolError("Timeout", "The program took too long."); } }).d)).toEqual({ kind: "error", message: "The program took too long." });
  });
});

const forgeRows = JSON.stringify([
  { number: 3, title: "Fix links", user: { login: "agent" }, head: { ref: "agent/fix" }, draft: false },
  { number: 4, title: "WIP: later", user: { login: "me" }, head: { ref: "later" } },
]);

describe("pull requests from Forgejo (TASK-10)", () => {
  it("calls the server's API with the token from the secret store and lists the answer", async () => {
    const { d, calls } = deps({ http: async () => ({ status: 200, body: forgeRows }) });
    const r = await listPullRequests(forgejo, d);
    if (r.kind !== "ok") throw new Error("expected ok");
    expect(calls.http).toEqual([{ url: "https://git.example.com/api/v1/repos/me/notes/pulls?state=open&limit=20", token: "tok-SECRET" }]);
    expect(r.items.map((p) => [p.number, p.author, p.branch, p.draft, p.url])).toEqual([
      [3, "agent", "agent/fix", false, "https://git.example.com/me/notes/pulls/3"],
      [4, "me", "later", true, "https://git.example.com/me/notes/pulls/4"],
    ]);
    expect(calls.tool).toHaveLength(0);
  });

  it("works with no token for a public repository", async () => {
    const noToken: ParsedRemote = { ...forgejo, tokenSecretId: undefined };
    const { d, calls } = deps();
    expect(await listPullRequests(noToken, d)).toEqual({ kind: "ok", items: [] });
    expect(calls.http[0]!.token).toBeUndefined();
  });

  it("asks for a token when the repository is private, and says when the token is wrong", async () => {
    const noToken: ParsedRemote = { ...forgejo, tokenSecretId: undefined };
    for (const status of [401, 403, 404]) {
      expect(await listPullRequests(noToken, deps({ http: async () => ({ status, body: "{}" }) }).d), String(status)).toEqual({ kind: "needs-token" });
      expect(await listPullRequests(forgejo, deps({ http: async () => ({ status, body: "{}" }) }).d), String(status)).toEqual({ kind: "bad-token" });
    }
  });

  it("treats a chosen secret that is empty as no token", async () => {
    const { d, calls } = deps({ secret: null });
    await listPullRequests(forgejo, d);
    expect(calls.http[0]!.token).toBeUndefined();
  });

  it("reports other statuses, bad answers and network problems without the token", async () => {
    expect(await listPullRequests(forgejo, deps({ http: async () => ({ status: 500, body: "" }) }).d)).toEqual({ kind: "error", message: "The server answered 500." });
    expect(await listPullRequests(forgejo, deps({ http: async () => ({ status: 200, body: "<html>" }) }).d)).toMatchObject({ kind: "error" });
    const net = await listPullRequests(forgejo, deps({ http: async () => { throw new HttpError("Redirect", "git.example.com redirected the request, which is not followed."); } }).d);
    expect(net).toEqual({ kind: "error", message: "git.example.com redirected the request, which is not followed." });
    expect(JSON.stringify(net)).not.toContain("tok-SECRET");
  });
});

describe("other hosts (TASK-10)", () => {
  it("do not list pull requests, and make no call", async () => {
    const { d, calls } = deps();
    for (const kind of ["gitlab", "bitbucket"] as const) {
      expect(await listPullRequests({ kind, host: "h.example.com", path: "o/r", webBase: "https://h.example.com" }, d)).toEqual({ kind: "unsupported-host" });
    }
    expect(await listPullRequests(undefined, d)).toEqual({ kind: "unsupported-host" });
    expect(calls.tool).toHaveLength(0);
    expect(calls.http).toHaveLength(0);
  });
});

describe("wording for each state (TASK-14)", () => {
  const states: PullRequestState[] = [
    { kind: "not-installed" }, { kind: "not-logged-in" }, { kind: "needs-token" }, { kind: "bad-token" },
    { kind: "unsupported-host" }, { kind: "error", message: "The server answered 500." },
  ];

  it("gives every failure one sentence that says what to do, and a list needs none", () => {
    const sentences = states.map((s) => describePullRequestState(s, github));
    for (const t of sentences) expect(t, String(t)).toBeTruthy();
    expect(new Set(sentences).size).toBe(states.length);
    expect(describePullRequestState({ kind: "ok", items: [] }, github)).toBeUndefined();
  });

  it("points at the right fix for each one", () => {
    expect(describePullRequestState({ kind: "not-installed" }, github)).toMatch(/gh/);
    expect(describePullRequestState({ kind: "not-logged-in" }, github)).toMatch(/gh auth login/);
    expect(describePullRequestState({ kind: "needs-token" }, forgejo)).toMatch(/Self-hosted servers/);
    expect(describePullRequestState({ kind: "bad-token" }, forgejo)).toMatch(/secret/);
    expect(describePullRequestState({ kind: "error", message: "boom" }, github)).toBe("boom");
  });

  it("tells a known host without support apart from an unlisted server", () => {
    expect(describePullRequestState({ kind: "unsupported-host" }, { ...github, kind: "gitlab" })).toMatch(/GitHub and Forgejo only/);
    expect(describePullRequestState({ kind: "unsupported-host" }, undefined)).toMatch(/not listed/);
  });
});
