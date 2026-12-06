/**
 * Writing a link. A repaired link keeps the style it had (wikilink or Markdown,
 * embed or not, its shown text and its `#heading`), whatever the vault's setting
 * for new links is; only where it points changes. The path part comes from
 * Obsidian (`fileToLinktext`), which already follows the vault's shortest,
 * relative or absolute setting.
 */

/** Which syntax a link was written in. */
export type LinkStyle = "wiki" | "markdown";

/** The syntax of an existing link. */
export function styleOf(original: string): LinkStyle {
  return original.startsWith("[[") || original.startsWith("![[") ? "wiki" : "markdown";
}

/** True for `![[x]]` and `![x](y)`. */
export function isEmbed(original: string): boolean {
  return original.startsWith("!");
}

/**
 * The shown text of a link as written: the part after `|` in a wikilink, or the text
 * in the brackets of a Markdown link. `undefined` when the link has none.
 */
export function aliasOf(original: string): string | undefined {
  const body = original.replace(/^!/, "");
  if (styleOf(original) === "wiki") {
    const bar = body.indexOf("|");
    return bar >= 0 ? body.slice(bar + 1, body.lastIndexOf("]]")) : undefined;
  }
  const close = body.indexOf("](");
  return body.startsWith("[") && close > 0 ? body.slice(1, close) : undefined;
}

/** Encodes a path for a Markdown link: each segment, with `/` kept and brackets and parentheses escaped. */
export function encodeMarkdownPath(path: string): string {
  return path.split("/").map((seg) => encodeURIComponent(seg).replace(/\(/g, "%28").replace(/\)/g, "%29")).join("/");
}

/** What is needed to write one link. */
export interface FormatRequest {
  style: LinkStyle;
  embed: boolean;
  /** The path as Obsidian would write it (with `.md` for a Markdown link to a note, without it for a wikilink). */
  linktext: string;
  /** `#heading` or `#^block`, with the `#`, or an empty string. */
  subpath: string;
  /** The shown text, if the link had any. A Markdown link needs some, so the file's name is used when missing. */
  alias?: string;
  /** The file's name without extension, for a Markdown link that had no text. */
  fallbackName: string;
}

/** Builds the link text. */
export function formatLink(req: FormatRequest): string {
  const bang = req.embed ? "!" : "";
  if (req.style === "wiki") {
    return `${bang}[[${req.linktext}${req.subpath}${req.alias !== undefined ? `|${req.alias}` : ""}]]`;
  }
  const label = req.alias ?? req.fallbackName;
  return `${bang}[${label}](${encodeMarkdownPath(req.linktext)}${req.subpath ? encodeURI(req.subpath) : ""})`;
}
