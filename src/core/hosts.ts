import type { CustomHost, HostKind, PluginSettings } from "../settings";

/**
 * Which servers the plugin knows how to build web addresses for (TASK-1).
 * Built-in hosts are fixed; anything else, such as a self-hosted Forgejo, is
 * added by the user in settings. A host the plugin does not know gets no
 * links at all, because a guessed link would often be a wrong one.
 */

/** A server resolved from a remote's host name. */
export interface ResolvedHost {
  /** Lowercase host name. */
  host: string;
  kind: HostKind;
  /** Web address with no trailing slash, for example `https://git.example.com`. */
  webBase: string;
  /** True when the user set the web address, so a port in a remote must not override it. */
  customWeb: boolean;
  /** Name of the Obsidian secret holding an access token, if any. */
  tokenSecretId?: string;
  builtin: boolean;
}

/** Hosts built in, with the kind of server each one is. */
const BUILTIN: Readonly<Record<string, HostKind>> = {
  "github.com": "github",
  "gitlab.com": "gitlab",
  "bitbucket.org": "bitbucket",
  "codeberg.org": "forgejo",
};

/** True when the host is one of the built-in servers. */
export function isBuiltinHost(host: string): boolean {
  return Object.prototype.hasOwnProperty.call(BUILTIN, host.toLowerCase());
}

/**
 * Cleans a host name typed by the user or read from a remote: trims, lowercases
 * and strips a scheme, credentials, port and path.
 * @returns the bare host name, or `undefined` when nothing valid remains.
 */
export function normalizeHostName(input: string): string | undefined {
  let h = input.trim().toLowerCase();
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  h = h.replace(/^[^@/]*@/, "");
  h = h.split("/")[0] ?? "";
  h = h.replace(/:\d+$/, "");
  // A hostname is labels of letters, digits and hyphens separated by dots. IPv6 literals are not supported.
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(h)) return undefined;
  return h;
}

/**
 * Validates a web address typed by the user. Only `https` is accepted, with no
 * credentials, query or fragment; a trailing slash is removed.
 * @returns the cleaned address, or `undefined` when it is not acceptable.
 */
export function normalizeWebUrl(input: string): string | undefined {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || !u.hostname) return undefined;
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

/** Why a host entry cannot be saved, or `undefined` when it is fine. */
export function validateHostEntry(entry: { host: string; webUrl?: string }, existing: readonly CustomHost[], editing?: string): string | undefined {
  const host = normalizeHostName(entry.host);
  if (!host) return "Enter just the server's name, for example git.example.com.";
  if (isBuiltinHost(host)) return `${host} is already built in.`;
  if (host !== editing && existing.some((h) => h.host === host)) return `${host} is already in the list.`;
  if (entry.webUrl && entry.webUrl.trim() && !normalizeWebUrl(entry.webUrl)) return "The web address must start with https:// and contain no password.";
  return undefined;
}

/**
 * Finds the server for a host name, looking at the built-in hosts first and
 * then the user's list.
 * @returns the server, or `undefined` for a host the plugin does not know.
 */
export function resolveHost(hostName: string, settings: Pick<PluginSettings, "customHosts">): ResolvedHost | undefined {
  const host = normalizeHostName(hostName);
  if (!host) return undefined;
  if (isBuiltinHost(host)) return { host, kind: BUILTIN[host]!, webBase: `https://${host}`, customWeb: false, builtin: true };
  const c = settings.customHosts.find((h) => h.host === host);
  if (!c) return undefined;
  return { host, kind: c.kind, webBase: c.webUrl ?? `https://${host}`, customWeb: c.webUrl !== undefined, tokenSecretId: c.tokenSecretId, builtin: false };
}
