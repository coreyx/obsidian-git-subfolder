import { describe, expect, it } from "vitest";
import { diffLinks, planRewrites, type LinkRef } from "../src/core/linkReport";

const ref = (source: string, original: string, link: string, target: string | undefined, start = 0, over: Partial<LinkRef> = {}): LinkRef => ({ source, original, link, target, start, kind: "link", ...over });
const move = (from: string, to: string) => ({ from, to, similarity: 100 });

describe("diffLinks", () => {
  it("leaves a link alone when it still resolves to where the file went", () => {
    const before = [ref("Out/x.md", "[[a]]", "a", "Agent/a.md")];
    const after = [ref("Out/x.md", "[[a]]", "a", "Agent/sub/a.md")];
    expect(diffLinks(before, after, [move("Agent/a.md", "Agent/sub/a.md")], [])).toEqual([]);
  });

  it("reports a path link that broke, with where it should point now", () => {
    const before = [ref("Out/x.md", "[a](../Agent/a.md)", "../Agent/a.md", "Agent/a.md")];
    const after = [ref("Out/x.md", "[a](../Agent/a.md)", "../Agent/a.md", undefined)];
    const [p] = diffLinks(before, after, [move("Agent/a.md", "Agent/sub/a.md")], []);
    expect(p).toMatchObject({ kind: "broken", was: "Agent/a.md", expected: "Agent/sub/a.md" });
  });

  it("reports a link that silently began pointing at a different note", () => {
    const before = [ref("Out/x.md", "[[c]]", "c", "Agent/c.md")];
    const after = [ref("Out/x.md", "[[c]]", "c", "Other/c.md")];
    const [p] = diffLinks(before, after, [move("Agent/c.md", "Agent/c2.md")], []);
    expect(p).toMatchObject({ kind: "retargeted", expected: "Agent/c2.md", nowPoints: "Other/c.md" });
  });

  it("reports the outgoing links of a note that moved", () => {
    const before = [ref("Agent/a.md", "[c](c.md)", "c.md", "Agent/c.md")];
    const after = [ref("Agent/sub/a.md", "[c](c.md)", "c.md", undefined)];
    const [p] = diffLinks(before, after, [move("Agent/a.md", "Agent/sub/a.md")], []);
    expect(p).toMatchObject({ kind: "broken", expected: "Agent/c.md" });
    expect(p!.ref.source).toBe("Agent/sub/a.md");
  });

  it("handles a note and its target moving together without a report", () => {
    const before = [ref("Agent/a.md", "[c](c.md)", "c.md", "Agent/c.md")];
    const after = [ref("Agent/sub/a.md", "[c](c.md)", "c.md", "Agent/sub/c.md")];
    expect(diffLinks(before, after, [move("Agent/a.md", "Agent/sub/a.md"), move("Agent/c.md", "Agent/sub/c.md")], [])).toEqual([]);
  });

  it("reports a link to a file the pull deleted, with nothing to repair it to", () => {
    const before = [ref("Out/x.md", "![[d]]", "d", "Agent/d.md", 0, { kind: "embed" })];
    const after = [ref("Out/x.md", "![[d]]", "d", undefined, 0, { kind: "embed" })];
    const [p] = diffLinks(before, after, [], ["Agent/d.md"]);
    expect(p).toMatchObject({ kind: "removed", was: "Agent/d.md" });
    expect(p!.expected).toBeUndefined();
  });

  it("ignores links that were already broken, and links to files nothing happened to", () => {
    const before = [ref("Out/x.md", "[[nope]]", "nope", undefined), ref("Out/x.md", "[[z]]", "z", "Elsewhere/z.md")];
    const after = [ref("Out/x.md", "[[nope]]", "nope", undefined), ref("Out/x.md", "[[z]]", "z", "Elsewhere/z.md")];
    expect(diffLinks(before, after, [move("Agent/a.md", "Agent/b.md")], [])).toEqual([]);
  });

  it("pairs repeated identical links in order", () => {
    const before = [ref("Out/x.md", "[[a]]", "a", "Agent/a.md", 0), ref("Out/x.md", "[[a]]", "a", "Agent/a.md", 40)];
    const after = [ref("Out/x.md", "[[a]]", "a", undefined, 0), ref("Out/x.md", "[[a]]", "a", undefined, 40)];
    expect(diffLinks(before, after, [move("Agent/a.md", "Agent/z.md")], []).map((p) => p.ref.start)).toEqual([0, 40]);
  });

  it("skips a link whose text the pull itself changed", () => {
    const before = [ref("Agent/n.md", "[[a]]", "a", "Agent/a.md")];
    const after = [ref("Agent/n.md", "[[b]]", "b", "Agent/b.md")];
    expect(diffLinks(before, after, [move("Agent/a.md", "Agent/b.md")], [])).toEqual([]);
  });
});

describe("planRewrites", () => {
  const make = (r: { target: string; subpath: string; display?: string; kind: string }) => `[${r.display ?? "x"}](${r.target.replace(/ /g, "%20")}${r.subpath})`;

  it("rewrites only problems with a known new place, keeping the heading and the shown text", () => {
    const problems = diffLinks(
      [ref("Out/x.md", "[a](../Agent/a.md#intro)", "../Agent/a.md#intro", "Agent/a.md", 10, { display: "a" }), ref("Out/x.md", "![[d]]", "d", "Agent/d.md", 50, { kind: "embed" })],
      [ref("Out/x.md", "[a](../Agent/a.md#intro)", "../Agent/a.md#intro", undefined, 10, { display: "a" }), ref("Out/x.md", "![[d]]", "d", undefined, 50, { kind: "embed" })],
      [move("Agent/a.md", "Agent/new place/a.md")], ["Agent/d.md"],
    );
    const rewrites = planRewrites(problems, make);
    expect(rewrites).toEqual([{ source: "Out/x.md", start: 10, original: "[a](../Agent/a.md#intro)", replacement: "[a](Agent/new%20place/a.md#intro)", target: "Agent/new place/a.md" }]);
  });

  it("skips a link the writer declines, one it would not change, and one with no known position", () => {
    const mk = (over: Partial<LinkRef>) => diffLinks([ref("S.md", "[[a]]", "a", "A/a.md", 0, over)], [ref("S.md", "[[a]]", "a", undefined, 0, over)], [move("A/a.md", "A/b.md")], []);
    expect(planRewrites(mk({}), () => undefined)).toEqual([]);
    expect(planRewrites(mk({}), (r) => r.original)).toEqual([]);
    expect(planRewrites(mk({ start: -1 }), () => "[[b]]")).toEqual([]);
  });

  it("orders rewrites by note and position", () => {
    const problems = diffLinks(
      [ref("B.md", "[[a]]", "a", "A/a.md", 9), ref("A.md", "[[a]]", "a", "A/a.md", 3), ref("A.md", "[[a]] ", "a", "A/a.md", 1)],
      [ref("B.md", "[[a]]", "a", undefined, 9), ref("A.md", "[[a]]", "a", undefined, 3), ref("A.md", "[[a]] ", "a", undefined, 1)],
      [move("A/a.md", "A/z.md")], [],
    );
    expect(planRewrites(problems, () => "[[z]]").map((r) => `${r.source}:${r.start}`)).toEqual(["A.md:1", "A.md:3", "B.md:9"]);
  });
});
