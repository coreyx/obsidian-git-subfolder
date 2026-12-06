import { describe, expect, it } from "vitest";
import { SPECDEVSHIP_FOLDERS, normalizeSparsePaths, parseSparseList, pathspecs, sparsePatterns, splitSparse } from "../src/core/sparse";

describe("normalizeSparsePaths", () => {
  it("accepts folders and files, one per line or comma-separated", () => {
    expect(normalizeSparsePaths("docs\nREADME.md, CHANGELOG.md\n  RELEASE_NOTES.md  ")).toEqual({ paths: ["docs", "README.md", "CHANGELOG.md", "RELEASE_NOTES.md"], problems: [] });
  });

  it("drops slashes at the ends, duplicates and entries inside another entry", () => {
    expect(normalizeSparsePaths("/docs/\ndocs\ndocs/guide\nsrc/a.md").paths).toEqual(["docs", "src/a.md"]);
  });

  it("keeps a folder that merely starts with another's name", () => {
    expect(normalizeSparsePaths("docs\ndocs2").paths).toEqual(["docs", "docs2"]);
  });

  it("refuses unsafe entries and says why", () => {
    const r = normalizeSparsePaths(["../x", "docs/../y", "*.md", "do?cs", "!docs", "#c", ":(top)x", ".git", ".git/config", "a//b", "ok", "back" + String.fromCharCode(92) + "slash", "./x"].join(String.fromCharCode(10)));
    expect(r.paths).toEqual(["ok"]);
    expect(r.problems).toHaveLength(12);
  });

  it("allows folders whose names start with .git", () => {
    expect(normalizeSparsePaths(".github\n.gitignore").paths).toEqual([".github", ".gitignore"]);
  });

  it("returns nothing for empty input", () => {
    expect(normalizeSparsePaths(" \n,\n")).toEqual({ paths: [], problems: [] });
  });
});

describe("sparsePatterns", () => {
  it("anchors each entry, with no trailing slash", () => {
    expect(sparsePatterns(["docs", "README.md"], false)).toEqual(["/docs", "/README.md"]);
  });

  it("adds the SpecDevShip folders once when asked", () => {
    expect(sparsePatterns(["docs", "spec"], true)).toEqual(["/docs", "/spec", "/analysis", "/investigations", "/pre-production"]);
    expect(SPECDEVSHIP_FOLDERS).toHaveLength(4);
  });
});

describe("reading Git's list back", () => {
  it("parses pattern lists and cone lists", () => {
    expect(parseSparseList("/docs\n/README.md\n\n/spec/\n")).toEqual(["docs", "README.md", "spec"]);
    expect(parseSparseList("docs\nsrc/a\n")).toEqual(["docs", "src/a"]);
  });

  it("ignores anything that is not a plain path", () => {
    expect(parseSparseList("/*\n!/code\n/docs\n")).toEqual(["docs"]);
  });

  it("recognizes the SpecDevShip folders only when all four are present", () => {
    expect(splitSparse(["docs", "spec", "analysis", "investigations", "pre-production"])).toEqual({ entries: ["docs"], specdevship: true });
    expect(splitSparse(["docs", "spec"])).toEqual({ entries: ["docs", "spec"], specdevship: false });
  });
});

describe("pathspecs", () => {
  it("makes each entry literal", () => {
    expect(pathspecs(["docs", "a b.md"])).toEqual([":(literal)docs", ":(literal)a b.md"]);
  });
});
