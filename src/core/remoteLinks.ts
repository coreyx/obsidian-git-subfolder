import { resolveHost } from "./hosts";
import type { HostKind, PluginSettings } from "../settings";

/**
 * Turns a remote's address into a description of where it lives on the web,
 * and builds links to the repository, a branch, a commit and a pull request
 * (TASK-3, TASK-4). It needs no network. A remote on a server the plugin does
 * not know gets no description, so no link is ever guessed.
 */

/** A remote, understood well enough to build web links. Credentials are never kept. */
export interface ParsedRemote {
  kind: HostKind;
  host: string;
  /** `owner/repo`, or `group/subgroup/repo` on GitLab; no `.git`, no slashes at the ends. */
  path: string;
  /** The server's web address without a trailing slash, for example `https://git.example.com`. */
  webBase: string;
  /** Name of the Obsidian secret holding an access token, if the user chose one. */
  tokenSecretId?: string;
}

/** A path segment may hold letters, digits, dots, dashes and underscores, and is never `.` or `..`. */
function validSegment(s: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(s) && s !== "." && s !== "..";
}

/** The user-visible part of an address, split into host, optional https port and path. */
interface Split {
  host: string;
  httpsPort?: string;
  path: string;
}

/**
 * Splits a remote address into host and path. Supported forms are
 * `https://[user@]host[:port]/path`, `ssh://[user@]host[:port]/path` and
 * `[user@]host:path`. A plain `http://` address, a local path or anything else
 * returns `undefined`, because the plugin only makes `https` links.
 */
function splitAddress(raw: string): Split | undefined {
  const url = raw.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/([^/]*)(\/.*)?$/i.exec(url);
  if (scheme) {
    const proto = scheme[1]!.toLowerCase();
    if (proto !== "https" && proto !== "ssh" && proto !== "git+ssh" && proto !== "ssh+git") return undefined;
    // Userinfo (credentials or the `git` user) is dropped here and never looked at again.
    const authority = scheme[2]!.replace(/^[^@]*@/, "");
    const m = /^([^:]+)(?::(\d+))?$/.exec(authority);
    if (!m) return undefined;
    return { host: m[1]!, httpsPort: proto === "https" ? m[2] : undefined, path: scheme[3] ?? "" };
  }
  // scp-like `git@host:owner/repo.git`. A single letter before the colon is a Windows drive, not a host.
  const scp = /^(?:[^@/\\\s]+@)?([A-Za-z0-9.-]+):(?!\/\/)(.+)$/.exec(url);
  if (scp && scp[1]!.length > 1) return { host: scp[1]!, path: scp[2]! };
  return undefined;
}

/**
 * Understands a remote address.
 * @param url The remote as Git reports it. It may contain credentials; they are ignored.
 * @param settings Where the user's own servers are listed.
 * @returns the remote's place on the web, or `undefined` when the server is not known,
 *   the address is not an `https` or `ssh` form, or the path is not a repository.
 */
export function parseRemote(url: string, settings: Pick<PluginSettings, "customHosts">): ParsedRemote | undefined {
  const split = splitAddress(url);
  if (!split) return undefined;
  const host = resolveHost(split.host, settings);
  if (!host) return undefined;

  let webBase = host.webBase;
  // A remote over https on a port is a web server on that port, unless the user gave the web address.
  if (split.httpsPort && !host.customWeb) webBase = `https://${host.host}:${split.httpsPort}`;

  let path = split.path.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/i, "");
  // A server under a sub-folder (https://host/forge) shows that folder at the front of an https path.
  const prefix = new URL(webBase).pathname.replace(/^\/+|\/+$/g, "");
  if (prefix && (path === prefix || path.startsWith(prefix + "/"))) path = path.slice(prefix.length).replace(/^\/+/, "");

  const segments = path.split("/");
  if (!segments.every(validSegment)) return undefined;
  // Most hosts use exactly owner/repo; GitLab also has groups and sub-groups.
  if (host.kind === "gitlab" ? segments.length < 2 : segments.length !== 2) return undefined;

  return { kind: host.kind, host: host.host, path: segments.join("/"), webBase, tokenSecretId: host.tokenSecretId };
}
