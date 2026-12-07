import { describe, expect, it } from "vitest";
import { ARCHIVE_END, ARCHIVE_START, applyArchiveNote, renderArchiveNote, userTextOf } from "../src/core/archiveNote";
import type { ArchivedProject } from "../src/settings";

const rec = (over: Partial<ArchivedProject> = {}): ArchivedProject => ({
  folder: { id: "x", path: "Work/Demo", mode: "independent" }, removed: true, archivedAt: "2026-03-04T05:06:07.000Z",
  remoteUrl: "git@github.com:octo/demo.git", branch: "main", last: { sha: "0123456789abcdef0123456789abcdef01234567", subject: "Fix the thing", time: 1_700_000_000 },
  ...over,
});
const none = { customHosts: [] };

describe("renderArchiveNote (TASK-9)", () => {
  it("links the remote, branch, last commit and pull requests, and says how to restore", () => {
    const text = renderArchiveNote(rec(), none);
    expect(text.startsWith(ARCHIVE_START)).toBe(true);
    expect(text.endsWith(ARCHIVE_END)).toBe(true);
    expect(text).toContain("[GitHub: octo/demo](https://github.com/octo/demo)");
    expect(text).toContain("[main](https://github.com/octo/demo/tree/main)");
    expect(text).toContain("[0123456](https://github.com/octo/demo/commit/0123456789abcdef0123456789abcdef01234567) Fix the thing (2023-11-14)");
    expect(text).toContain("[open pull requests](https://github.com/octo/demo/pulls)");
    expect(text).toContain("Restore archived project");
    expect(text).toContain("archived on 2026-03-04");
  });

  it("shows an unknown server's address as plain text and keeps included paths", () => {
    const text = renderArchiveNote(rec({ remoteUrl: "https://git.unlisted.example/a/b.git", sparse: { paths: ["docs", "README.md"], partial: true, specdevship: true } }), none);
    expect(text).not.toMatch(/\]\(https:\/\/git\.unlisted/);
    expect(text).toContain("git.unlisted.example");
    expect(text).toContain("`docs`, `README.md` and the SpecDevShip folders");
    expect(text).not.toContain("Pull requests");
  });

  it("does not write out a remote that is a folder on this computer", () => {
    const text = renderArchiveNote(rec({ remoteUrl: "/home/someone/remotes/demo.git" }), none);
    expect(text).toContain("a repository on this computer");
    expect(text).not.toContain("someone");
  });

  it("says so when there was no remote, and when the files were kept", () => {
    const text = renderArchiveNote(rec({ remoteUrl: undefined, removed: false }), none);
    expect(text).toContain("none was set");
    expect(text).toContain("still in this folder");
  });

  it("cannot be broken out of by a commit subject, and holds no local path or credential", () => {
    const evil = renderArchiveNote(rec({ last: { sha: "a".repeat(40), subject: "x](https://evil.example) <script>\n- injected", time: 0 } }), none);
    expect(evil).not.toContain("](https://evil.example)");
    expect(evil).not.toContain("<script>");
    expect(evil.split("\n").filter((l) => l.startsWith("- injected"))).toHaveLength(0);
    expect(evil).not.toMatch(/C:\\|\/Users\/|\/home\//);
  });
});

describe("applyArchiveNote and userTextOf (TASK-9)", () => {
  const section = renderArchiveNote(rec(), none);

  it("creates a new note with a title", () => {
    const note = applyArchiveNote(undefined, section, "Demo");
    expect(note.startsWith("# Demo\n\n" + ARCHIVE_START)).toBe(true);
  });

  it("replaces only the fenced part and keeps what the user wrote around it", () => {
    const first = applyArchiveNote(undefined, section, "Demo");
    const edited = `Why I put this away: slow.\n\n${first}\n\nMy checklist\n`;
    const next = renderArchiveNote(rec({ branch: "trunk" }), none);
    const updated = applyArchiveNote(edited, next, "Demo");
    expect(updated).toContain("Why I put this away: slow.");
    expect(updated).toContain("My checklist");
    expect(updated).toContain("/tree/trunk");
    expect(updated).not.toContain("/tree/main");
    expect(updated.match(new RegExp(ARCHIVE_START, "g"))).toHaveLength(1);
  });

  it("appends the section to a note that has none, without losing the text", () => {
    const updated = applyArchiveNote("Just my notes.\n", section, "Demo");
    expect(updated.startsWith("Just my notes.")).toBe(true);
    expect(updated).toContain(ARCHIVE_START);
  });

  it("reports the user's own text, and nothing when they added none", () => {
    const fresh = applyArchiveNote(undefined, section, "Demo");
    expect(userTextOf(fresh, "Demo")).toBe("");
    expect(userTextOf(`Mine.\n\n${fresh}`, "Demo")).toBe("Mine.");
  });
});
