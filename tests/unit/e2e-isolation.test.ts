import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { startRefusingProxy } from "../../scripts/e2e/refusing-proxy.mjs";

/**
 * The isolated extension e2e (scripts/e2e/local.mjs) claims "no outside network". These tests hold that claim to
 * the code: every way a Node process can open a connection or resolve a name is tried against an outside host and must
 * be refused and recorded, loopback must still work, and Chrome's refusing proxy must answer nothing.
 * Outside targets are a `.invalid` name and TEST-NET-1 addresses (RFC 6761, RFC 5737): even if the isolation were
 * broken, these reach no one.
 */
const root = path.resolve(import.meta.dirname, "../..");
const isolation = pathToFileURL(path.join(root, "scripts", "e2e", "no-network.mjs")).href;
const work = mkdtempSync(path.join(tmpdir(), "presign-isolation-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const PROBE = String.raw`
import dgram from "node:dgram";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import http2 from "node:http2";
import net from "node:net";
import tls from "node:tls";
const OUT = "outside.e2e.invalid";
const IP = "192.0.2.1";
const refused = (e) => (e && /e2e isolation/.test(String(e.message)) ? "refused" : "other:" + (e?.code ?? e?.message));
const viaSocket = (open) => new Promise((resolve) => {
  let s;
  try { s = open(); } catch (e) { return resolve(refused(e)); }
  s.on("connect", () => (s.destroy(), resolve("CONNECTED")));
  s.on("secureConnect", () => (s.destroy(), resolve("CONNECTED")));
  s.on("error", (e) => resolve(refused(e)));
});
const t = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r("TIMEOUT (a connection was attempted)"), 3000).unref())]);
const results = {};
results.fetch = await t(fetch("http://" + OUT + "/").then(() => "CONNECTED", refused));
results.fetchIp = await t(fetch("http://" + IP + "/").then(() => "CONNECTED", refused));
results.httpRequest = await t(new Promise((r) => { try { http.get("http://" + IP + "/", () => r("CONNECTED")).on("error", (e) => r(refused(e))); } catch (e) { r(refused(e)); } }));
results.httpsRequest = await t(new Promise((r) => { try { https.get("https://" + OUT + "/", () => r("CONNECTED")).on("error", (e) => r(refused(e))); } catch (e) { r(refused(e)); } }));
results.httpAgentless = await t(new Promise((r) => { const req = new http.ClientRequest({ host: IP, port: 80, path: "/" }, () => r("CONNECTED")); req.on("error", (e) => r(refused(e))); req.end(); }));
results.netConnect = await t(viaSocket(() => net.connect(80, IP)));
results.netConnectName = await t(viaSocket(() => net.connect({ host: OUT, port: 443 })));
results.netSocket = await t(viaSocket(() => new net.Socket().connect({ host: IP, port: 80 })));
results.tlsConnect = await t(viaSocket(() => tls.connect({ host: OUT, port: 443 })));
results.http2 = await t(new Promise((r) => { const c = http2.connect("https://" + IP); c.on("connect", () => (c.close(), r("CONNECTED"))); c.on("error", (e) => r(refused(e))); }));
results.dnsLookup = await t(new Promise((r) => dns.lookup(OUT, (e) => r(e ? refused(e) : "RESOLVED"))));
results.dnsResolve = await t(new Promise((r) => dns.resolve4(OUT, (e) => r(e ? refused(e) : "RESOLVED"))));
results.dnsPromises = await t(dns.promises.lookup(OUT).then(() => "RESOLVED", refused));
results.dnsResolver = await t(new dns.promises.Resolver().resolveTxt(OUT).then(() => "RESOLVED", refused));
results.udp = await t(new Promise((r) => { const s = dgram.createSocket("udp4"); s.send(Buffer.from("x"), 53, IP, (e) => (s.close(), r(e ? refused(e) : "SENT"))); }));
// Loopback still works: a local server, reached by name and by address.
const server = http.createServer((_q, s) => s.end("ok"));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
results.loopbackFetch = await fetch("http://127.0.0.1:" + port + "/").then((x) => x.text(), (e) => "error:" + e.message);
results.loopbackName = await new Promise((r) => http.get("http://localhost:" + port + "/", (res) => { let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => r(b)); }).on("error", (e) => r("error:" + e.message)));
server.close();
console.log(JSON.stringify(results));
process.exit(0);
`;

function probe() {
  const log = path.join(work, `blocked-${Date.now()}.log`);
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", PROBE], {
    env: { ...process.env, NODE_OPTIONS: `--import=${isolation}`, E2E_BLOCKED_LOG: log },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { results: JSON.parse(out.trim().split("\n").at(-1) ?? "{}") as Record<string, string>, log: readFileSync(log, "utf8") };
}

describe("isolated e2e: Node processes cannot reach an outside host", () => {
  const { results, log } = probe();

  it.each([
    "fetch",
    "fetchIp",
    "httpRequest",
    "httpsRequest",
    "httpAgentless",
    "netConnect",
    "netConnectName",
    "netSocket",
    "tlsConnect",
    "http2",
    "dnsLookup",
    "dnsResolve",
    "dnsPromises",
    "dnsResolver",
    "udp",
  ])("%s to an outside host is refused by the isolation", (channel) => {
    expect(results[channel]).toBe("refused");
  });

  it("records each refused host (never a path) in the blocked log", () => {
    expect(log).toMatch(/outside\.e2e\.invalid/);
    expect(log).toMatch(/192\.0\.2\.1/);
    expect(log).not.toMatch(/\/\S/);
  });

  it("still lets loopback through, by address and by name", () => {
    expect(results.loopbackFetch).toBe("ok");
    expect(results.loopbackName).toBe("ok");
  });
});

describe("isolated e2e: Chrome's refusing proxy", () => {
  it("forwards nothing: a plain request and a CONNECT are refused and recorded by host", async () => {
    const log = path.join(work, "proxy.log");
    const proxy = await startRefusingProxy(log);
    try {
      const [host, port] = proxy.address.split(":");
      const net = await import("node:net");
      const ask = (raw: string) =>
        new Promise<string>((resolve) => {
          const s = net.connect(Number(port), host, () => s.write(raw));
          let b = "";
          s.on("data", (d) => (b += d.toString()));
          s.on("close", () => resolve(b));
          s.on("error", () => resolve(b));
        });
      expect(await ask("GET http://outside.e2e.invalid/secret-path HTTP/1.1\r\nHost: outside.e2e.invalid\r\n\r\n")).toMatch(/^HTTP\/1\.1 403/);
      expect(await ask("CONNECT 192.0.2.1:443 HTTP/1.1\r\nHost: 192.0.2.1:443\r\n\r\n")).toMatch(/^HTTP\/1\.1 403/);
      expect(proxy.attempts).toEqual(["http outside.e2e.invalid", "connect 192.0.2.1"]);
      expect(readFileSync(log, "utf8")).toBe("http outside.e2e.invalid\nconnect 192.0.2.1\n");
    } finally {
      await proxy.close();
    }
  });
});
