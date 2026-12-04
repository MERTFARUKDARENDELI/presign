// Loaded with `--import` into the local Presign server during the isolated e2e (scripts/e2e/local.mjs), and inherited
// by every Node process it starts (NODE_OPTIONS): a connection to any host other than loopback fails and its host
// (never the URL, which may carry a key) is appended to E2E_BLOCKED_LOG. Covered, at the lowest layer Node offers:
//   - TCP: net.Socket.prototype.connect, which net.connect, tls.connect, http(s), http2 and undici (global fetch) all
//     go through — so raw sockets are covered too, not only fetch;
//   - UDP: dgram sockets (send / connect) to a non-loopback address;
//   - DNS: dns.lookup / dns.resolve* and their promise forms, for any non-loopback name, so a name cannot leak
//     through a lookup either;
//   - fetch and http(s).request / get keep their earlier, earlier-failing checks (same log, clearer error).
// IPC (a socket path or a Windows pipe) and loopback stay open: the server, the mock RPC and the test talk over them.
// tests/unit/e2e-isolation.test.ts proves each of these refuses an outside host and still lets loopback through.
import { appendFileSync } from "node:fs";
import dgram from "node:dgram";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const LOG = process.env.E2E_BLOCKED_LOG;
const strip = (host) => String(host ?? "").replace(/^\[|\]$/g, "").replace(/%.*$/, "");
const loopback = (host) => {
  const h = strip(host).toLowerCase();
  // Only the bare name: a "*.localhost" name would go to the OS resolver, which on Windows can turn it into an outside
  // DNS query. Nothing in the e2e uses one, so it is refused like any other outside name.
  if (h === "" || h === "localhost" || h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
  if (/^127(\.\d{1,3}){3}$/.test(h)) return true;
  return /^::ffff:127(\.\d{1,3}){3}$/.test(h);
};
const blocked = (via, host) => {
  if (LOG) {
    try {
      appendFileSync(LOG, `${via} ${strip(host)}\n`);
    } catch {
      // the log is best effort; the connection is refused either way
    }
  }
  const error = new Error(`e2e isolation: connection to ${strip(host)} refused`);
  error.code = "E2E_ISOLATION";
  return error;
};

// ---- fetch and http(s): refuse before anything is built (the TCP layer below would refuse anyway)
const realFetch = globalThis.fetch;
globalThis.fetch = async function isolatedFetch(input, init) {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (!loopback(url.hostname)) throw blocked("fetch", url.hostname);
  return realFetch(input, init);
};

for (const [name, mod] of [["http", http], ["https", https]]) {
  for (const method of ["request", "get"]) {
    const real = mod[method];
    mod[method] = function isolatedRequest(...args) {
      const first = args[0];
      const host = typeof first === "string" || first instanceof URL ? new URL(first).hostname : (first?.hostname ?? first?.host ?? "localhost");
      if (!loopback(host)) throw blocked(`${name}.${method}`, host);
      return Reflect.apply(real, this, args);
    };
  }
}

// ---- TCP: every client socket, whoever opens it
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function isolatedConnect(...args) {
  // net.connect / tls.connect pass [options, cb]; a direct call may pass (port, host, cb), (path, cb) or (options, cb).
  let first = args[0];
  if (Array.isArray(first)) first = first[0];
  let ipc = false;
  let host;
  if (first && typeof first === "object") {
    if (first.path != null) ipc = true;
    else host = first.host ?? first.hostname ?? "localhost";
  } else if (typeof first === "string" && !/^\d+$/.test(first)) {
    ipc = true; // a socket path or a named pipe
  } else {
    host = typeof args[1] === "string" ? args[1] : "localhost";
  }
  if (!ipc && !loopback(host)) {
    const error = blocked("net.connect", host);
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return Reflect.apply(realConnect, this, args);
};

// ---- UDP
for (const method of ["send", "connect"]) {
  const real = dgram.Socket.prototype[method];
  dgram.Socket.prototype[method] = function isolatedDatagram(...args) {
    // send(msg, [offset, length,] port, address, cb) / connect(port, address, cb): the address is the first string
    // after the message (send) or the port (connect).
    const address = args.slice(1).find((a) => typeof a === "string");
    if (address !== undefined && !loopback(address)) {
      const error = blocked(`dgram.${method}`, address);
      const cb = args.findLast((a) => typeof a === "function");
      process.nextTick(() => (cb ? cb(error) : this.emit("error", error)));
      return;
    }
    return Reflect.apply(real, this, args);
  };
}

// ---- DNS: no lookup of an outside name at all
const dnsMethods = ["lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCaa", "resolveCname", "resolveMx", "resolveNaptr", "resolveNs", "resolvePtr", "resolveSoa", "resolveSrv", "resolveTxt", "reverse"];
for (const method of dnsMethods) {
  const real = dns[method];
  if (typeof real !== "function") continue;
  dns[method] = function isolatedDns(name, ...rest) {
    if (!loopback(name)) {
      const error = blocked(`dns.${method}`, name);
      const cb = rest.findLast((a) => typeof a === "function");
      if (cb) process.nextTick(() => cb(error));
      return undefined;
    }
    return Reflect.apply(real, this, [name, ...rest]);
  };
  const realPromise = dns.promises[method];
  if (typeof realPromise === "function") {
    dns.promises[method] = async function isolatedDnsPromise(name, ...rest) {
      if (!loopback(name)) throw blocked(`dns.promises.${method}`, name);
      return Reflect.apply(realPromise, this, [name, ...rest]);
    };
  }
}
for (const Resolver of [dns.Resolver, dns.promises.Resolver]) {
  for (const method of dnsMethods) {
    const real = Resolver.prototype[method];
    if (typeof real !== "function") continue;
    Resolver.prototype[method] = function isolatedResolver(name, ...rest) {
      if (!loopback(name)) {
        const error = blocked(`dns.Resolver.${method}`, name);
        const cb = rest.findLast((a) => typeof a === "function");
        if (cb) {
          process.nextTick(() => cb(error));
          return undefined;
        }
        return Promise.reject(error);
      }
      return Reflect.apply(real, this, [name, ...rest]);
    };
  }
}
