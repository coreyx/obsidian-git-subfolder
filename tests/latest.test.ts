import { describe, expect, it } from "vitest";
import { latestRows } from "../src/core/latest";
import type { LatestCommits } from "../src/core/repo";
import type { ParsedRemote } from "../src/core/remoteLinks";

const parsed: ParsedRemote = { kind: "github", host: "github.com", path: "octo/demo", webBase: "https://github.com" };
const sha = (c: string): string => c.repeat(40);
const commit = (c: string, subject = `commit ${c}`) => ({ sha: sha(c), shortSha: sha(c).slice(0, 7), author: "a", time: 1_700_000_000, subject });

describe("latest commit rows (TASK-13)", () => {
  it("links both hashes for a pushed commit on a known server", () => {
    const latest: LatestCommits = { local: { ...commit("a"), pushed: true }, remote: commit("a") };
    const rows = latestRows({ url: "u", parsed }, latest, false);
    expect(rows.map((r) => [r.which, r.label, r.href, r.note])).toEqual([
      ["yours", "Yours", `https://github.com/octo/demo/commit/${sha("a")}`, undefined],
      ["remote", "Remote", `https://github.com/octo/demo/commit/${sha("a")}`, undefined],
    ]);
  });

  it("does not link an unpushed commit, says so, and still links the remote's older one", () => {
    const latest: LatestCommits = { local: { ...commit("b"), pushed: false }, remote: commit("a") };
    const [yours, remote] = latestRows({ url: "u", parsed }, latest, false);
    expect(yours).toMatchObject({ href: undefined, note: "not pushed" });
    expect(yours!.why).toMatch(/Not pushed/);
    expect(remote!.href).toContain(sha("a"));
  });

  it("gives no links and no note for a server that is not listed", () => {
    const latest: LatestCommits = { local: { ...commit("a"), pushed: true }, remote: commit("a") };
    const rows = latestRows({ url: "git@git.example.net:me/n.git" }, latest, false);
    expect(rows.every((r) => r.href === undefined)).toBe(true);
    expect(rows[0]!.note).toBeUndefined();
    expect(rows.every((r) => /not listed/.test(r.why ?? ""))).toBe(true);
  });

  it("explains a folder with no remote, without calling it unpushed", () => {
    const rows = latestRows(undefined, { local: { ...commit("a"), pushed: false } }, false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ href: undefined, note: undefined, why: "This folder has no remote." });
  });

  it("shows only the remote row, linked and labelled, for a subtree", () => {
    const rows = latestRows({ url: "u", parsed }, { remote: { ...commit("c"), subject: "", time: 0, author: "" } }, true);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ which: "remote", href: `https://github.com/octo/demo/commit/${sha("c")}`, note: "as of your last sync" });
  });

  it("never invents a local row for a subtree, and returns nothing when there is nothing", () => {
    expect(latestRows({ url: "u", parsed }, { local: { ...commit("a"), pushed: true } }, true)).toEqual([]);
    expect(latestRows(undefined, undefined, false)).toEqual([]);
    expect(latestRows(undefined, {}, false)).toEqual([]);
  });

  it("builds a link only from a real hexadecimal hash", () => {
    const bad = { ...commit("a"), sha: "not-a-hash", shortSha: "not-a-h" };
    expect(latestRows({ url: "u", parsed }, { remote: bad }, false)[0]!.href).toBeUndefined();
  });
});
