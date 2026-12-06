import { afterEach, describe, expect, it } from "vitest";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { HttpError, httpsGet, type Transport } from "../src/core/http";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); })));
});

/** Starts a plain-HTTP server on a free port and returns its address and what it saw. */
async function serve(handler: (req: { url: string; headers: IncomingHttpHeaders }, res: import("node:http").ServerResponse) => void) {
  const seen: { url: string; headers: IncomingHttpHeaders }[] = [];
  const server = createServer((req, res) => {
    const info = { url: req.url ?? "", headers: req.headers };
    seen.push(info);
    handler(info, res);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { port, seen, url: (path = "/") => `https://127.0.0.1:${port}${path}` };
}

/** Sends the "https" request to the local plain server, so the real client code runs without TLS. */
const viaHttp: Transport = (o, cb) => httpRequest({ hostname: o.hostname, port: o.port, path: o.path, method: o.method, headers: o.headers }, cb);

describe("httpsGet (TASK-9)", () => {
  it("reads a JSON answer and sends no authorization without a token", async () => {
    const s = await serve((_, res) => { res.setHeader("content-type", "application/json"); res.end('{"ok":true}'); });
    const r = await httpsGet(s.url("/api/x?state=open"), {}, viaHttp);
    expect(r).toEqual({ status: 200, body: '{"ok":true}' });
    expect(s.seen[0]!.url).toBe("/api/x?state=open");
    expect(s.seen[0]!.headers.authorization).toBeUndefined();
    expect(s.seen[0]!.headers.accept).toBe("application/json");
  });

  it("sends the token only as an Authorization header", async () => {
    const s = await serve((_, res) => res.end("[]"));
    await httpsGet(s.url("/api/x"), { token: "tok-SECRET-1" }, viaHttp);
    expect(s.seen[0]!.headers.authorization).toBe("token tok-SECRET-1");
    expect(s.seen[0]!.url).not.toContain("tok-SECRET-1");
  });

  it("returns a server's error status instead of throwing", async () => {
    const s = await serve((_, res) => { res.statusCode = 404; res.end("{}"); });
    expect((await httpsGet(s.url(), {}, viaHttp)).status).toBe(404);
  });

  it("never follows a redirect, so the token cannot be sent elsewhere", async () => {
    const elsewhere = await serve((_, res) => res.end("stolen"));
    const s = await serve((_, res) => { res.statusCode = 302; res.setHeader("location", elsewhere.url("/steal")); res.end(); });
    const err = await httpsGet(s.url(), { token: "tok-SECRET-2" }, viaHttp).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).kind).toBe("Redirect");
    expect(elsewhere.seen).toHaveLength(0);
    expect((err as Error).message).not.toContain("tok-SECRET-2");
  });

  it("refuses anything that is not a plain https address, before connecting", async () => {
    for (const url of ["http://example.com/x", "ftp://example.com/x", "https://user:pw@example.com/x", "not a url", "file:///etc/passwd"]) {
      await expect(httpsGet(url, { token: "t" }), url).rejects.toMatchObject({ kind: "NotHttps" });
    }
  });

  it("gives up after the timeout", async () => {
    const s = await serve(() => undefined);
    await expect(httpsGet(s.url(), { timeoutMs: 200 }, viaHttp)).rejects.toMatchObject({ kind: "Timeout" });
  });

  it("stops an answer that is too large", async () => {
    const s = await serve((_, res) => res.end("x".repeat(5000)));
    await expect(httpsGet(s.url(), { maxBytes: 1000 }, viaHttp)).rejects.toMatchObject({ kind: "TooLarge" });
  });

  it("can be cancelled, including before it starts", async () => {
    const s = await serve(() => undefined);
    const ac = new AbortController();
    const p = httpsGet(s.url(), { signal: ac.signal }, viaHttp);
    setTimeout(() => ac.abort(), 100);
    await expect(p).rejects.toMatchObject({ kind: "Cancelled" });
    await expect(httpsGet(s.url(), { signal: ac.signal }, viaHttp)).rejects.toMatchObject({ kind: "Cancelled" });
  });

  it("explains an unreachable server without echoing the path or token", async () => {
    const s = await serve(() => undefined);
    const dead = s.url("/private/path?secret=1");
    for (const sv of servers.splice(0)) await new Promise<void>((r) => sv.close(() => r()));
    const err = (await httpsGet(dead, { token: "tok-SECRET-3" }, viaHttp).catch((e: unknown) => e)) as HttpError;
    expect(err.kind).toBe("Network");
    expect(err.message).not.toMatch(/private|secret|tok-SECRET-3/);
  });

  it("names a certificate problem as one", async () => {
    const certFail: Transport = (o, cb) => {
      const req = httpRequest({ hostname: "127.0.0.1", port: 1, path: o.path, method: o.method }, cb);
      req.removeAllListeners("error");
      queueMicrotask(() => req.emit("error", Object.assign(new Error("self signed https://x/secret"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" })));
      return req;
    };
    const err = (await httpsGet("https://git.example.com/x", { token: "t" }, certFail).catch((e: unknown) => e)) as HttpError;
    expect(err.kind).toBe("Certificate");
    expect(err.message).toBe("git.example.com's certificate is not trusted.");
  });
});
