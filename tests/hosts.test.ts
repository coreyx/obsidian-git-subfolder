import { describe, expect, it } from "vitest";
import { isBuiltinHost, normalizeHostName, normalizeWebUrl, resolveHost, validateHostEntry } from "../src/core/hosts";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/settings";

describe("host names", () => {
  it("are reduced to a bare lowercase host", () => {
    expect(normalizeHostName("Git.Example.COM")).toBe("git.example.com");
    expect(normalizeHostName("https://user:pw@git.example.com:3000/some/path")).toBe("git.example.com");
    expect(normalizeHostName("  forge.example.org:22 ")).toBe("forge.example.org");
  });

  it("reject anything that is not a host name", () => {
    for (const bad of ["", "   ", "has space.com", "a_b.example.com", "-bad.example.com", "x..y", "[::1]", "javascript:alert(1)//"]) {
      expect(normalizeHostName(bad), bad).toBeUndefined();
    }
  });
});

describe("web addresses", () => {
  it("accept https, drop the trailing slash, and keep a port or sub-folder", () => {
    expect(normalizeWebUrl("https://git.example.com/")).toBe("https://git.example.com");
    expect(normalizeWebUrl("https://git.example.com:3000/forge/")).toBe("https://git.example.com:3000/forge");
  });

  it("refuse http, credentials, queries and non-URLs", () => {
    for (const bad of ["http://git.example.com", "https://u:p@git.example.com", "https://git.example.com/?x=1", "https://git.example.com/#f", "git.example.com", "javascript:alert(1)", ""]) {
      expect(normalizeWebUrl(bad), bad).toBeUndefined();
    }
  });
});

describe("host entries", () => {
  const existing = [{ host: "git.example.com", kind: "forgejo" as const }];

  it("accept a new host and an optional web address", () => {
    expect(validateHostEntry({ host: "forge.example.org" }, existing)).toBeUndefined();
    expect(validateHostEntry({ host: "forge.example.org", webUrl: "https://forge.example.org:3000" }, existing)).toBeUndefined();
  });

  it("explain each refusal", () => {
    expect(validateHostEntry({ host: "not a host" }, existing)).toMatch(/server's name/);
    expect(validateHostEntry({ host: "github.com" }, existing)).toMatch(/built in/);
    expect(validateHostEntry({ host: "git.example.com" }, existing)).toMatch(/already in the list/);
    expect(validateHostEntry({ host: "forge.example.org", webUrl: "http://forge.example.org" }, existing)).toMatch(/https/);
  });

  it("allow editing an entry without it clashing with itself", () => {
    expect(validateHostEntry({ host: "git.example.com" }, existing, "git.example.com")).toBeUndefined();
  });
});

describe("resolving a host", () => {
  it("knows the built-in servers, including Codeberg as Forgejo", () => {
    expect(resolveHost("github.com", DEFAULT_SETTINGS)).toMatchObject({ kind: "github", webBase: "https://github.com", builtin: true });
    expect(resolveHost("GitLab.com", DEFAULT_SETTINGS)?.kind).toBe("gitlab");
    expect(resolveHost("bitbucket.org", DEFAULT_SETTINGS)?.kind).toBe("bitbucket");
    expect(resolveHost("codeberg.org", DEFAULT_SETTINGS)?.kind).toBe("forgejo");
    expect(isBuiltinHost("codeberg.org")).toBe(true);
  });

  it("uses the user's list, with its web address and secret name", () => {
    const settings = { customHosts: [{ host: "git.example.com", kind: "forgejo" as const, webUrl: "https://git.example.com:3000", tokenSecretId: "my-forge-token" }] };
    expect(resolveHost("git.example.com", settings)).toMatchObject({ kind: "forgejo", webBase: "https://git.example.com:3000", customWeb: true, tokenSecretId: "my-forge-token", builtin: false });
  });

  it("returns nothing for a host it does not know", () => {
    expect(resolveHost("unknown.example.net", DEFAULT_SETTINGS)).toBeUndefined();
    expect(resolveHost("", DEFAULT_SETTINGS)).toBeUndefined();
  });
});

describe("settings with servers", () => {
  it("default to pull requests off, no gh path and no servers", () => {
    const s = normalizeSettings(undefined);
    expect(s).toMatchObject({ showPullRequests: false, ghPath: "", customHosts: [] });
  });

  it("default to checking links read-only, and never to editing them", () => {
    expect(normalizeSettings(undefined)).toMatchObject({ checkLinksAfterPull: true, fixLinksInFolder: false, fixLinksAutomatically: false });
    expect(normalizeSettings({ checkLinksAfterPull: "yes" }).checkLinksAfterPull).toBe(true);
  });

  it("keep a saved link repair only when it is well formed", () => {
    const good = { at: 5, changes: [{ source: "a.md", original: "[[x]]", replacement: "[[y]]", start: 3 }] };
    expect(normalizeSettings({ lastLinkFix: good }).lastLinkFix).toEqual(good);
    expect(normalizeSettings({ lastLinkFix: { at: 5, changes: [{ source: 1 }] } }).lastLinkFix).toBeUndefined();
    expect(normalizeSettings({ lastLinkFix: "nope" }).lastLinkFix).toBeUndefined();
    expect(normalizeSettings(undefined).lastLinkFix).toBeUndefined();
  });

  it("leave outbound-link warnings off, and remember a folder the user silenced", () => {
    expect(normalizeSettings(undefined).warnOutboundLinks).toBe(false);
    expect(normalizeSettings({ warnOutboundLinks: "yes" }).warnOutboundLinks).toBe(false);
    const s = normalizeSettings({ warnOutboundLinks: true, folders: [{ id: "a", path: "Agent", mode: "independent", ignoreOutbound: true }, { id: "b", path: "B", mode: "independent", ignoreOutbound: "x" }] });
    expect(s.warnOutboundLinks).toBe(true);
    expect(s.folders[0]?.ignoreOutbound).toBe(true);
    expect(s.folders[1]?.ignoreOutbound).toBeUndefined();
  });

  it("keep the terminal program empty by default, and ignore a value that is not text", () => {
    expect(normalizeSettings(undefined).terminalPath).toBe("");
    expect(normalizeSettings({ terminalPath: "wezterm" }).terminalPath).toBe("wezterm");
    expect(normalizeSettings({ terminalPath: 5 }).terminalPath).toBe("");
  });

  it("keep an older settings file working with no migration", () => {
    const s = normalizeSettings({ schemaVersion: 1, gitPath: "git", folders: [] });
    expect(s.customHosts).toEqual([]);
    expect(s.showPullRequests).toBe(false);
  });

  it("clean stored servers: bad kinds, duplicates, built-ins and bad addresses are dropped", () => {
    const s = normalizeSettings({
      customHosts: [
        { host: "Git.Example.com", kind: "forgejo", webUrl: "https://git.example.com:3000/", tokenSecretId: "tok" },
        { host: "git.example.com", kind: "gitlab" },
        { host: "github.com", kind: "github" },
        { host: "x.example.com", kind: "mercurial" },
        { host: "y.example.com", kind: "github", webUrl: "http://y.example.com" },
        { host: 5, kind: "github" },
        "nope",
      ],
    });
    expect(s.customHosts).toEqual([
      { host: "git.example.com", kind: "forgejo", webUrl: "https://git.example.com:3000", tokenSecretId: "tok" },
      { host: "y.example.com", kind: "github" },
    ]);
  });

  it("never holds a token value, only a secret name", () => {
    const s = normalizeSettings({ customHosts: [{ host: "git.example.com", kind: "forgejo", tokenSecretId: "my-token", token: "SECRET-VALUE" }] });
    expect(JSON.stringify(s)).not.toContain("SECRET-VALUE");
  });
});
