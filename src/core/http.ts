import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";

/**
 * A deliberately small HTTPS client for reading JSON from a Git host (TASK-9).
 * It exists so a token can be sent with full control over where it goes: the
 * address must be `https`, a redirect is never followed (so the token cannot
 * be handed to another address), the answer is size-limited, and no error
 * message ever contains the token or the request path.
 */

/** Why a request gave no answer. A server's own error status is returned, not thrown. */
export type HttpErrorKind = "NotHttps" | "Redirect" | "Timeout" | "Cancelled" | "TooLarge" | "Certificate" | "Network";

/** A request that could not be completed. The message is safe to show. */
export class HttpError extends Error {
  /** @param kind What went wrong. */
  constructor(readonly kind: HttpErrorKind, message: string) {
    super(message);
    this.name = "HttpError";
  }
}

/** Options for one request. */
export interface HttpOptions {
  /** Sent as `Authorization: token <value>`; never logged or put in an error. */
  token?: string;
  /** Milliseconds before giving up. Default 15000. */
  timeoutMs?: number;
  /** Largest answer accepted, in bytes. Default 2 MiB. */
  maxBytes?: number;
  signal?: AbortSignal;
}

/** What came back. */
export interface HttpResult {
  status: number;
  body: string;
}

/** The request function, replaceable so tests need no TLS or network. */
export type Transport = (options: RequestOptions, callback: (res: IncomingMessage) => void) => ClientRequest;

/** Certificate problems Node reports, which deserve their own explanation. */
const CERT_CODES = new Set(["DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "CERT_NOT_YET_VALID"]);

/**
 * Reads a URL over HTTPS with a GET.
 * @param url Must be `https:`. Anything else is refused before a connection is made.
 * @param options Token, limits and cancellation.
 * @param transport Only tests pass this.
 * @throws HttpError for a redirect, timeout, cancellation, oversize answer, certificate or network problem.
 */
export function httpsGet(url: string, options: HttpOptions = {}, transport: Transport = httpsRequest): Promise<HttpResult> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return Promise.reject(new HttpError("NotHttps", "The address is not valid."));
  }
  if (u.protocol !== "https:" || u.username || u.password) return Promise.reject(new HttpError("NotHttps", "Only plain https addresses are used."));
  if (options.signal?.aborted) return Promise.reject(new HttpError("Cancelled", "Cancelled."));

  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  return new Promise<HttpResult>((resolve, reject) => {
    let settled = false;
    // The request is created after the handlers that may need to destroy it, so it is held here.
    const held: { req?: ClientRequest } = {};
    const done = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const fail = (kind: HttpErrorKind, message: string): void => done(() => {
      held.req?.destroy();
      reject(new HttpError(kind, message));
    });
    const onAbort = (): void => fail("Cancelled", "Cancelled.");
    const timer = setTimeout(() => fail("Timeout", `${u.hostname} did not answer in time.`), options.timeoutMs ?? 15000);
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "git-subfolder-obsidian-plugin" };
    if (options.token) headers.Authorization = `token ${options.token}`;
    const req = held.req = transport({ protocol: "https:", hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: "GET", headers }, (res) => {
      const status = res.statusCode ?? 0;
      // A redirect could send the token elsewhere, so it is reported and never followed.
      if (status >= 300 && status < 400) {
        res.resume();
        fail("Redirect", `${u.hostname} redirected the request, which is not followed.`);
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) fail("TooLarge", `${u.hostname} sent more than the plugin accepts.`);
        else chunks.push(c);
      });
      res.on("end", () => done(() => resolve({ status, body: Buffer.concat(chunks).toString("utf8") })));
      res.on("error", () => fail("Network", `The connection to ${u.hostname} was lost.`));
    });
    req.on("error", (e: NodeJS.ErrnoException) => {
      // Only the error code is used: the message could echo the address.
      if (e.code && CERT_CODES.has(e.code)) fail("Certificate", `${u.hostname}'s certificate is not trusted.`);
      else fail("Network", `Could not reach ${u.hostname}${e.code ? ` (${e.code})` : ""}.`);
    });
    req.end();
  });
}
