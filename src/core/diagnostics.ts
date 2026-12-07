import { redact } from "../git/log";
import type { EnvState } from "./detect";
import type { OgitProbe } from "./ogit";
import type { FolderSnapshot } from "./store";
import type { PluginSettings } from "../settings";

/** Everything the diagnostics text is built from. */
export interface DiagnosticsInput {
  pluginVersion: string;
  env: EnvState;
  ogit: OgitProbe;
  settings: PluginSettings;
  snapshots: readonly FolderSnapshot[];
  /** Counts from the last link check, with no note names. */
  linkCounts?: { broken: number; retargeted: number; removed: number; canvases: number };
  /** Whether a named secret holds a value. The value itself is never read into the report. */
  secretIsSet?: (id: string) => boolean;
  /** Home directory, masked as `~`. */
  homePath?: string;
}

/**
 * Builds the text the user can copy into a bug report. It names versions,
 * modes and vault-relative paths only: absolute paths become `<vault>` or `~`,
 * and credentials are stripped from every remote address (REQ-11.0.5).
 */
export function buildDiagnostics(input: DiagnosticsInput): string {
  const { env, settings } = input;
  const mask = (text: string): string => redact(text, { vaultPath: env.vaultAbs, homePath: input.homePath });
  const lines = [
    `Git Subfolder ${input.pluginVersion}`,
    `Git: ${env.git.ok ? env.git.version ?? "found" : "not found"}`,
    `Git subtree: ${env.subtree ? "available" : "missing"}`,
    `Vault repository: ${env.parent.kind === "none" ? "none" : env.parent.kind === "root" ? "at the vault root" : "above the vault"}`,
    `obsidian-git: ${input.ogit.enabled ? "enabled" : "not enabled"}`,
    `Pull strategy: ${settings.pullStrategy}; auto-fetch ${settings.autoFetchMinutes} min; auto-pull when safe ${settings.autoPullWhenSafe ? "on" : "off"}`,
    `Pull requests: ${settings.showPullRequests ? "on" : "off"}`,
    // Server names are left out on purpose: a report may be pasted somewhere public.
    ...settings.customHosts.map((h, i) => `Server ${i + 1}: ${h.kind}${h.kind === "forgejo" ? `, token ${h.tokenSecretId && input.secretIsSet?.(h.tokenSecretId) ? "set" : "not set"}` : ""}`),
    `Link check after a pull: ${settings.checkLinksAfterPull ? "on" : "off"}${input.linkCounts ? `; last result: ${input.linkCounts.broken} broken, ${input.linkCounts.retargeted} redirected, ${input.linkCounts.removed} removed, ${input.linkCounts.canvases} canvases` : ""}`,
    `Parallel Git commands: ${settings.parallelGit}`,
    `Archived projects: ${settings.archived.length} (${settings.archived.filter((a) => a.removed).length} with files removed)`,
    `Folders (${settings.folders.length}):`,
  ];
  for (const f of settings.folders) {
    const snap = input.snapshots.find((s) => s.id === f.id);
    const remote = f.subtree ? ` remote ${f.subtree.remote} branch ${f.subtree.branch}` : "";
    lines.push(`- ${f.path}: ${f.mode}, state ${snap?.state.kind ?? "unknown"}${snap?.sparse ? ", partial checkout" : ""}${remote}${snap?.error ? `, problem: ${snap.error}` : ""}`);
  }
  for (const i of env.issues) lines.push(`Issue: ${i.message}`);
  return mask(lines.join("\n"));
}
