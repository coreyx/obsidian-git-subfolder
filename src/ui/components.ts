import { setIcon } from "obsidian";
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
