import { describe, expect, it } from "vitest";
import type { LinkRef } from "../src/core/linkReport";
import { findOutbound, isInside, outboundKey } from "../src/core/outbound";

const ref = (source: string, original: string, target?: string, kind: LinkRef["kind"] = "link"): LinkRef => ({ source, original, link: original, kind, start: 0, target });

describe("findOutbound", () => {
  it("reports wikilinks, Markdown links, embeds and attachments that leave the folder", () => {
    const refs = [
      ref("Agent/a.md", "[[Notes/b]]", "Notes/b.md"),
      ref("Agent/a.md", "[b](../Notes/b.md)", "Notes/b.md"),
      ref("Agent/a.md", "![[pic.png]]", "Attachments/pic.png", "embed"),
      ref("Agent/sub/c.md", "[x](../../Top.md)", "Top.md"),
    ];
    expect(findOutbound(refs, "Agent").map((l) => l.target)).toEqual(["Notes/b.md", "Notes/b.md", "Attachments/pic.png", "Top.md"]);
  });

  it("ignores links inside the folder, web links and unresolved links", () => {
    const refs = [ref("Agent/a.md", "[[c]]", "Agent/c.md"), ref("Agent/a.md", "[w](https://example.com)"), ref("Agent/a.md", "[[missing]]", undefined)];
    expect(findOutbound(refs, "Agent")).toEqual([]);
  });

  it("ignores notes outside the folder", () => {
    expect(findOutbound([ref("Notes/b.md", "[[Agent/a]]", "Agent/a.md"), ref("Notes/b.md", "[[c]]", "Notes/c.md")], "Agent")).toEqual([]);
  });

  it("does not confuse a folder with one whose name starts the same", () => {
    expect(isInside("Agent", "Agent2/x.md")).toBe(false);
    expect(findOutbound([ref("Agent/a.md", "[[x]]", "Agent2/x.md")], "Agent")).toHaveLength(1);
    expect(findOutbound([ref("Agent2/a.md", "[[x]]", "Elsewhere/x.md")], "Agent")).toEqual([]);
  });

  it("works for a folder nested in the vault and tolerates a trailing slash", () => {
    expect(findOutbound([ref("Work/Agent/a.md", "[[x]]", "Work/x.md")], "Work/Agent/")).toHaveLength(1);
    expect(findOutbound([ref("Work/Agent/a.md", "[[x]]", "Work/Agent/x.md")], "Work/Agent")).toEqual([]);
  });
});

describe("outboundKey", () => {
  it("is the same for the same set in any order, and differs when it changes", () => {
    const a = findOutbound([ref("Agent/a.md", "[[x]]", "x.md"), ref("Agent/a.md", "[[y]]", "y.md")], "Agent");
    expect(outboundKey(a)).toBe(outboundKey([...a].reverse()));
    expect(outboundKey(a)).not.toBe(outboundKey(a.slice(1)));
  });
});
