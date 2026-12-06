import { describe, expect, it } from "vitest";
import { aliasOf, encodeMarkdownPath, formatLink, isEmbed, styleOf } from "../src/core/linkText";

describe("reading an existing link", () => {
  it("tells the syntax and whether it embeds", () => {
    expect(styleOf("[[a]]")).toBe("wiki");
    expect(styleOf("![[a.png]]")).toBe("wiki");
    expect(styleOf("[a](a.md)")).toBe("markdown");
    expect(styleOf("![a](a.png)")).toBe("markdown");
    expect(isEmbed("![[a]]")).toBe(true);
    expect(isEmbed("[[a]]")).toBe(false);
  });

  it("finds the shown text", () => {
    expect(aliasOf("[[a|see a]]")).toBe("see a");
    expect(aliasOf("[[a#Intro|the intro]]")).toBe("the intro");
    expect(aliasOf("[[a]]")).toBeUndefined();
    expect(aliasOf("[see a](../a.md)")).toBe("see a");
    expect(aliasOf("![Diagram](pic.png)")).toBe("Diagram");
  });
});

describe("formatLink", () => {
  const base = { subpath: "", fallbackName: "a" };
  it("writes a wikilink with its alias and heading, as an embed when it was one", () => {
    expect(formatLink({ ...base, style: "wiki", embed: false, linktext: "Agent/sub/a", subpath: "#Intro", alias: "see a" })).toBe("[[Agent/sub/a#Intro|see a]]");
    expect(formatLink({ ...base, style: "wiki", embed: true, linktext: "pic.png" })).toBe("![[pic.png]]");
  });

  it("writes a Markdown link with an encoded path, keeping the text and heading", () => {
    expect(formatLink({ ...base, style: "markdown", embed: false, linktext: "../Agent/new place/a.md", alias: "see a", subpath: "#Intro" })).toBe("[see a](../Agent/new%20place/a.md#Intro)");
    expect(formatLink({ ...base, style: "markdown", embed: true, linktext: "img/pic (1).png", alias: "" })).toBe("![](img/pic%20(1).png)".replace("(1)", "%281%29"));
  });

  it("uses the file's name when a Markdown link had no text", () => {
    expect(formatLink({ ...base, style: "markdown", embed: false, linktext: "a.md" })).toBe("[a](a.md)");
  });

  it("keeps a heading with spaces working", () => {
    expect(formatLink({ ...base, style: "markdown", embed: false, linktext: "a.md", alias: "a", subpath: "#My heading" })).toBe("[a](a.md#My%20heading)");
  });
});

describe("encodeMarkdownPath", () => {
  it("keeps slashes, encodes spaces, accents and brackets", () => {
    expect(encodeMarkdownPath("Agent Notes é/a (b).md")).toBe("Agent%20Notes%20%C3%A9/a%20%28b%29.md");
    expect(encodeMarkdownPath("../x/y.md")).toBe("../x/y.md");
  });
});
