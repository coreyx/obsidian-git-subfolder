import { describe, expect, it } from "vitest";
import { parseRemote } from "../src/core/remoteLinks";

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
    for (const bad of ["", "   ", "C:\Users\someone\repo", "C:/repo", "/home/someone/repo.git", "../relative/repo", "http://github.com/octo/demo.git", "file:///tmp/repo.git", "https://unknown.example.net/a/b.git", "https://github.com/octo", "https://github.com/octo/demo/extra", "https://github.com/../etc", "javascript:alert(1)", "https://github.com/octo/de mo"]) {
      expect(parseRemote(bad, none), bad).toBeUndefined();
    }
  });
});
