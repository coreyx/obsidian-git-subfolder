import { describe, expect, it } from "vitest";
import { branchUrlFor, commitUrlFor, hostOfRemote, parseRemote, pullUrlFor, remoteBranchOf, remoteUrlFor, siteName, type ParsedRemote } from "../src/core/remoteLinks";

const forge = { customHosts: [{ host: "git.example.com", kind: "forgejo" as const }] };
const none = { customHosts: [] };

describe("parsing remote addresses", () => {
  it("understands every address form on GitHub", () => {
    for (const url of ["https://github.com/octo/demo.git", "https://github.com/octo/demo", "https://github.com/octo/demo/", "git@github.com:octo/demo.git", "ssh://git@github.com/octo/demo.git", "ssh://git@github.com:22/octo/demo.git", "github.com:octo/demo"]) {
      expect(parseRemote(url, none), url).toMatchObject({ kind: "github", host: "github.com", path: "octo/demo", webBase: "https://github.com" });
    }
  });

  it("understands GitLab groups and sub-groups", () => {
    expect(parseRemote("git@gitlab.com:team/sub/group/proj.git", none)).toMatchObject({ kind: "gitlab", path: "team/sub/group/proj" });
    expect(parseRemote("https://gitlab.com/team/proj", none)?.path).toBe("team/proj");
    expect(parseRemote("https://gitlab.com/justone", none)).toBeUndefined();
  });

  it("understands Bitbucket and Codeberg (Forgejo)", () => {
    expect(parseRemote("git@bitbucket.org:work/repo.git", none)).toMatchObject({ kind: "bitbucket", path: "work/repo" });
    expect(parseRemote("https://codeberg.org/someone/project.git", none)).toMatchObject({ kind: "forgejo", webBase: "https://codeberg.org" });
  });

  it("throws away credentials and never keeps them", () => {
    const r = parseRemote("https://alice:s3cret-token@github.com/octo/demo.git", none);
    expect(r).toMatchObject({ path: "octo/demo" });
    expect(JSON.stringify(r)).not.toContain("s3cret");
    expect(JSON.stringify(r)).not.toContain("alice");
    expect(JSON.stringify(parseRemote("https://oauth2:glpat-abc@gitlab.com/g/p.git", none))).not.toContain("glpat");
  });

  it("uses the user's own servers", () => {
    expect(parseRemote("git@git.example.com:me/notes.git", forge)).toMatchObject({ kind: "forgejo", host: "git.example.com", webBase: "https://git.example.com", path: "me/notes" });
    expect(parseRemote("git@git.example.com:me/notes.git", none)).toBeUndefined();
  });

  it("follows a port on an https remote, but not the ssh port", () => {
    expect(parseRemote("https://git.example.com:3000/me/notes.git", forge)?.webBase).toBe("https://git.example.com:3000");
    expect(parseRemote("ssh://git@git.example.com:2222/me/notes.git", forge)?.webBase).toBe("https://git.example.com");
  });

  it("prefers the web address the user set, and drops a sub-folder prefix from the path", () => {
    const withWeb = { customHosts: [{ host: "git.example.com", kind: "forgejo" as const, webUrl: "https://git.example.com:8443/forge" }] };
    expect(parseRemote("https://git.example.com:3000/forge/me/notes.git", withWeb)).toMatchObject({ webBase: "https://git.example.com:8443/forge", path: "me/notes" });
    expect(parseRemote("git@git.example.com:me/notes.git", withWeb)).toMatchObject({ webBase: "https://git.example.com:8443/forge", path: "me/notes" });
  });

  it("carries the secret name but nothing else about tokens", () => {
    const withToken = { customHosts: [{ host: "git.example.com", kind: "forgejo" as const, tokenSecretId: "forge-token" }] };
    expect(parseRemote("git@git.example.com:me/notes.git", withToken)?.tokenSecretId).toBe("forge-token");
  });

  it("refuses anything that is not a known server's repository", () => {
    for (const bad of ["", "   ", "C:\\Users\\someone\\repo", "C:/repo", "/home/someone/repo.git", "../relative/repo", "http://github.com/octo/demo.git", "file:///tmp/repo.git", "https://unknown.example.net/a/b.git", "https://github.com/octo", "https://github.com/octo/demo/extra", "https://github.com/../etc", "javascript:alert(1)", "https://github.com/octo/de mo"]) {
      expect(parseRemote(bad, none), bad).toBeUndefined();
    }
  });
});

describe("building links", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const at = (kind: ParsedRemote["kind"], webBase = "https://h.example.com", path = "o/r"): ParsedRemote => ({ kind, host: "h.example.com", path, webBase });

  it("uses each host's own address layout", () => {
    expect(remoteUrlFor(at("github"))).toBe("https://h.example.com/o/r");
    expect(branchUrlFor(at("github"), "main")).toBe("https://h.example.com/o/r/tree/main");
    expect(commitUrlFor(at("github"), sha)).toBe(`https://h.example.com/o/r/commit/${sha}`);
    expect(pullUrlFor(at("github"), 7)).toBe("https://h.example.com/o/r/pull/7");

    expect(branchUrlFor(at("gitlab", undefined, "g/s/r"), "main")).toBe("https://h.example.com/g/s/r/-/tree/main");
    expect(commitUrlFor(at("gitlab"), sha)).toBe(`https://h.example.com/o/r/-/commit/${sha}`);
    expect(pullUrlFor(at("gitlab"), 7)).toBe("https://h.example.com/o/r/-/merge_requests/7");

    expect(branchUrlFor(at("bitbucket"), "main")).toBe("https://h.example.com/o/r/src/main");
    expect(commitUrlFor(at("bitbucket"), sha)).toBe(`https://h.example.com/o/r/commits/${sha}`);
    expect(pullUrlFor(at("bitbucket"), 7)).toBe("https://h.example.com/o/r/pull-requests/7");

    expect(branchUrlFor(at("forgejo"), "main")).toBe("https://h.example.com/o/r/src/branch/main");
    expect(commitUrlFor(at("forgejo"), sha)).toBe(`https://h.example.com/o/r/commit/${sha}`);
    expect(pullUrlFor(at("forgejo"), 7)).toBe("https://h.example.com/o/r/pulls/7");
  });

  it("keeps the slash in a branch name and escapes the rest", () => {
    expect(branchUrlFor(at("github"), "feature/add x")).toBe("https://h.example.com/o/r/tree/feature/add%20x");
    expect(branchUrlFor(at("github"), "fix#1?x=2")).toBe("https://h.example.com/o/r/tree/fix%231%3Fx%3D2");
    expect(branchUrlFor(at("forgejo"), "release/1.0")).toBe("https://h.example.com/o/r/src/branch/release/1.0");
  });

  it("keeps a port and sub-folder in the web address", () => {
    expect(remoteUrlFor(at("forgejo", "https://git.example.com:3000/forge"))).toBe("https://git.example.com:3000/forge/o/r");
  });

  it("refuses anything that could escape the repository or is not a real object", () => {
    expect(branchUrlFor(at("github"), "")).toBeUndefined();
    expect(branchUrlFor(at("github"), "../x")).toBeUndefined();
    expect(branchUrlFor(at("github"), "a//b")).toBeUndefined();
    expect(commitUrlFor(at("github"), "not-a-hash")).toBeUndefined();
    expect(commitUrlFor(at("github"), "abc")).toBeUndefined();
    expect(commitUrlFor(at("github"), "../../x")).toBeUndefined();
    expect(pullUrlFor(at("github"), 0)).toBeUndefined();
    expect(pullUrlFor(at("github"), 1.5)).toBeUndefined();
    expect(pullUrlFor(at("github"), Number.NaN)).toBeUndefined();
  });

  it("only ever produces https addresses", () => {
    const r = parseRemote("git@github.com:octo/demo.git", { customHosts: [] })!;
    for (const url of [remoteUrlFor(r), branchUrlFor(r, "main"), commitUrlFor(r, "abcdef1"), pullUrlFor(r, 3)]) {
      expect(url).toMatch(/^https:\/\//);
    }
  });
});

describe("helpers for the view (TASK-12)", () => {
  it("finds the host of any https or ssh remote, known or not", () => {
    expect(hostOfRemote("git@git.example.com:me/notes.git")).toBe("git.example.com");
    expect(hostOfRemote("https://alice:tok@Forge.Example.org:3000/me/notes.git")).toBe("forge.example.org");
    expect(hostOfRemote("ssh://git@git.example.com:2222/me/notes.git")).toBe("git.example.com");
    expect(hostOfRemote("/home/someone/repo.git")).toBeUndefined();
    expect(hostOfRemote("C:\\repos\\x")).toBeUndefined();
    expect(hostOfRemote("http://git.example.com/a/b.git")).toBeUndefined();
  });

  it("names well-known sites and shows any other server by its host", () => {
    expect(siteName({ host: "github.com" })).toBe("GitHub");
    expect(siteName({ host: "codeberg.org" })).toBe("Codeberg");
    expect(siteName({ host: "git.example.com" })).toBe("git.example.com");
  });

  it("works out the branch on the remote from the upstream", () => {
    expect(remoteBranchOf("origin/main", "origin")).toBe("main");
    expect(remoteBranchOf("origin/feature/x", "origin")).toBe("feature/x");
    expect(remoteBranchOf("other/main", "origin")).toBeUndefined();
    expect(remoteBranchOf(undefined, "origin")).toBeUndefined();
    expect(remoteBranchOf("origin/", "origin")).toBeUndefined();
  });
});
