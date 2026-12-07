import type { ArchivedProject, PluginSettings } from "../settings";
import { branchUrlFor, commitUrlFor, hostOfRemote, parseRemote, pullsListUrlFor, remoteUrlFor, siteName } from "./remoteLinks";

/** Lines that fence off the part of the note the plugin owns. Anything outside them is the user's. */
export const ARCHIVE_START = "<!-- git-subfolder:archive:start -->";
export const ARCHIVE_END = "<!-- git-subfolder:archive:end -->";

/** Makes text from a remote safe to put in one line of Markdown: no line breaks, no link or HTML syntax. */
function plain(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/([\\`*_{}[\]<>()#+!|~])/g, "\\$1");
}

/** A Markdown link, or just the text when there is no web address for it. */
function link(label: string, url: string | undefined): string {
  return url ? `[${plain(label)}](${url})` : plain(label);
}

/**
 * Builds the part of an archived project's note that the plugin keeps up to date:
 * links to the remote, branch, last commit and pull requests, and how to restore.
 * Contains no local path and no credential.
 */
export function renderArchiveNote(rec: ArchivedProject, settings: Pick<PluginSettings, "customHosts">): string {
  const parsed = rec.remoteUrl ? parseRemote(rec.remoteUrl, settings) : undefined;
  const lines: string[] = [ARCHIVE_START, `This project was archived on ${rec.archivedAt.slice(0, 10)}.${rec.removed ? " Its files are not in this vault." : " Its files are still in this folder, but the plugin no longer manages them."}`, ""];
  if (rec.remoteUrl) {
    // An address that is not on a server (a folder on this computer) is not written out: it is a local path.
    const shown = parsed ? link(`${siteName(parsed)}: ${parsed.path}`, remoteUrlFor(parsed)) : hostOfRemote(rec.remoteUrl) ? plain(rec.remoteUrl) : "a repository on this computer";
    lines.push(`- **Remote:** ${shown}`);
    if (rec.branch) lines.push(`- **Branch:** ${link(rec.branch, parsed ? branchUrlFor(parsed, rec.branch) : undefined)}`);
    if (rec.last) {
      const when = rec.last.time > 0 ? ` (${new Date(rec.last.time * 1000).toISOString().slice(0, 10)})` : "";
      lines.push(`- **Last commit:** ${link(rec.last.sha.slice(0, 7), parsed ? commitUrlFor(parsed, rec.last.sha) : undefined)} ${plain(rec.last.subject)}${when}`);
    }
    if (parsed) lines.push(`- **Pull requests:** ${link("open pull requests", pullsListUrlFor(parsed))}`);
  } else {
    lines.push("- **Remote:** none was set.");
  }
  if (rec.sparse && rec.sparse.paths.length > 0) lines.push(`- **Included:** ${rec.sparse.paths.map((p) => `\`${p.replace(/`/g, "")}\``).join(", ")}${rec.sparse.specdevship ? " and the SpecDevShip folders" : ""}`);
  lines.push("", "To bring it back, run the command **Git Subfolder: Restore archived project…**.", ARCHIVE_END);
  return lines.join("\n");
}

/**
 * Puts `section` into a note. Replaces the fenced part when the note has one, so
 * whatever the user wrote around it stays; otherwise adds the section at the end.
 * @param existing The note's current text, or `undefined` for a new note.
 * @param title Heading for a new note.
 */
export function applyArchiveNote(existing: string | undefined, section: string, title: string): string {
  if (existing === undefined) return `# ${plain(title)}\n\n${section}\n`;
  const start = existing.indexOf(ARCHIVE_START);
  const end = existing.indexOf(ARCHIVE_END);
  if (start >= 0 && end > start) return existing.slice(0, start) + section + existing.slice(end + ARCHIVE_END.length);
  return `${existing.replace(/\s+$/, "")}\n\n${section}\n`;
}

/** What the user wrote in the note outside the fenced part, without the generated heading; empty when they added nothing. */
export function userTextOf(note: string, title: string): string {
  const start = note.indexOf(ARCHIVE_START);
  const end = note.indexOf(ARCHIVE_END);
  const rest = start >= 0 && end > start ? note.slice(0, start) + note.slice(end + ARCHIVE_END.length) : note;
  return rest.replace(`# ${plain(title)}`, "").trim();
}
