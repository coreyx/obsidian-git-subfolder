import { moment, setIcon } from "obsidian";
import type { StatusChange } from "../git/parse";

/** Options for {@link button}. */
export interface ButtonOptions {
  text?: string;
  /** Lucide icon name. */
  icon?: string;
  /** Accessible name; defaults to the text. Required for icon-only buttons. */
  label?: string;
  /** Extra CSS classes. */
  cls?: string | string[];
  /** Marks the button as the primary call to action. */
  primary?: boolean;
  disabled?: boolean;
  onClick: (ev: MouseEvent) => unknown;
}

/**
 * Creates a button with an optional icon and an accessible name. Icon-only
 * buttons must pass `label`, because screen readers cannot read an icon.
 */
export function button(parent: HTMLElement, opts: ButtonOptions): HTMLButtonElement {
  const classes = ["gsf-btn", ...(Array.isArray(opts.cls) ? opts.cls : opts.cls ? [opts.cls] : [])];
  if (opts.primary) classes.push("mod-cta");
  const el = parent.createEl("button", { cls: classes });
  const label = opts.label ?? opts.text;
  if (label) el.setAttribute("aria-label", label);
  if (opts.icon) setIcon(el.createSpan({ cls: "gsf-btn-icon" }), opts.icon);
  if (opts.text) el.createSpan({ text: opts.text });
  el.disabled = !!opts.disabled;
  el.addEventListener("click", (ev) => void opts.onClick(ev));
  return el;
}

/** Visual weight of a banner. */
export type BannerKind = "info" | "warning" | "error";

/**
 * A message strip with an icon and a text label of its kind, so the meaning
 * never depends on colour alone.
 */
export function banner(parent: HTMLElement, kind: BannerKind, text: string, actions: ButtonOptions[] = []): HTMLElement {
  const el = parent.createDiv({ cls: ["gsf-banner", `gsf-banner-${kind}`], attr: { role: kind === "error" ? "alert" : "status" } });
  setIcon(el.createSpan({ cls: "gsf-banner-icon" }), kind === "info" ? "info" : kind === "warning" ? "alert-triangle" : "alert-octagon");
  el.createSpan({ cls: "gsf-visually-hidden", text: kind === "info" ? "Note: " : kind === "warning" ? "Warning: " : "Problem: " });
  el.createSpan({ cls: "gsf-banner-text", text });
  if (actions.length > 0) {
    const row = el.createDiv({ cls: "gsf-banner-actions" });
    for (const a of actions) button(row, a);
  }
  return el;
}

/** Plain-language label for a change, so the list never relies on colour. */
export function changeLabel(c: StatusChange): string {
  if (c.kind === "untracked") return "New";
  if (c.kind === "unmerged") return "Conflict";
  if (c.kind === "rename") return "Renamed";
  const code = c.index !== "." ? c.index : c.worktree;
  return code === "A" ? "Added" : code === "D" ? "Deleted" : code === "R" ? "Renamed" : "Modified";
}

/** Single-letter marker shown next to the label, like Git's own. */
export function changeLetter(c: StatusChange): string {
  if (c.kind === "untracked") return "U";
  if (c.kind === "unmerged") return "!";
  return (c.index !== "." ? c.index : c.worktree) || "M";
}

/** Renders unified-diff text into `parent` with a class per line kind (no HTML injection). */
export function renderDiff(parent: HTMLElement, text: string): void {
  const box = parent.createEl("pre", { cls: "gsf-diff" });
  if (text.trim() === "") {
    box.createSpan({ text: "No textual changes to show." });
    return;
  }
  for (const line of text.split("\n")) {
    const kind = line.startsWith("+++") || line.startsWith("---") ? "meta" : line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx";
    box.createDiv({ cls: ["gsf-diff-line", `gsf-diff-${kind}`], text: line });
  }
}

/** Options for {@link externalLink}. */
export interface LinkOptions {
  text: string;
  /** The address. Anything but `https://` is refused and shown as plain text instead. */
  href: string;
  /** Accessible name, such as "Open branch main on GitHub". */
  label: string;
  /** Show the small "opens outside Obsidian" icon (default true). */
  icon?: boolean;
  cls?: string;
}

/**
 * A real link that opens in the user's browser. It is a focusable `<a>` with an
 * accessible name, so it works with the keyboard and screen readers. The
 * address is checked to be `https`, and the text is set as text, never markup.
 */
export function externalLink(parent: HTMLElement, opts: LinkOptions): HTMLElement {
  if (!/^https:\/\//i.test(opts.href)) return disabledLink(parent, opts.text, "This address cannot be opened.", opts.cls);
  const a = parent.createEl("a", { cls: ["gsf-link", ...(opts.cls ? [opts.cls] : [])], href: opts.href, attr: { "aria-label": opts.label, title: opts.href, rel: "noopener noreferrer" } });
  a.createSpan({ text: opts.text });
  if (opts.icon !== false) setIcon(a.createSpan({ cls: "gsf-link-icon" }), "external-link");
  a.addEventListener("click", (ev) => {
    // Open it ourselves, once, so Obsidian's own link handling does not open it a second time.
    ev.preventDefault();
    ev.stopPropagation();
    window.open(opts.href);
  });
  return a;
}

/**
 * Text standing where a link would be, when there is nothing to link to. The
 * reason is in the tooltip and in the accessible name, so it is not just greyed out.
 */
export function disabledLink(parent: HTMLElement, text: string, why: string, cls?: string): HTMLElement {
  return parent.createSpan({ cls: ["gsf-link-off", ...(cls ? [cls] : [])], text, attr: { title: why, "aria-label": `${text} (${why})`, tabindex: "0" } });
}

/** "3 hours ago" for a time in Unix seconds, or an empty string when the time is unknown. */
export function relativeTime(unixSeconds: number): string {
  return unixSeconds > 0 ? moment.unix(unixSeconds).fromNow() : "";
}

/** A small pill with text, used for mode and state badges. */
export function badge(parent: HTMLElement, text: string, icon?: string, title?: string): HTMLElement {
  const el = parent.createSpan({ cls: "gsf-badge", attr: title ? { title } : {} });
  if (icon) setIcon(el.createSpan({ cls: "gsf-badge-icon" }), icon);
  el.createSpan({ text });
  return el;
}

/** Human wording for a folder mode. */
export function modeLabel(mode: string): string {
  return mode === "independent" ? "Independent" : mode === "submodule" ? "Submodule" : mode === "subtree" ? "Subtree" : mode;
}
