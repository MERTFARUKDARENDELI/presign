// The only way out for the Chrome the isolated e2e starts (scripts/e2e/local.mjs → scripts/extension-e2e.mjs): Chrome
// is told to send every non-loopback request to this proxy, which answers none of them. Each attempt is recorded by
// host (never the path, which may carry a key) and refused: a CONNECT (https, wss) is answered 403 and closed, a
// plain request 403, and a raw connection that is neither is closed. Nothing is ever forwarded, so a request that
// reaches this proxy reaches no one. Loopback does not come here (Chrome sends it directly; see the flags in
// scripts/extension-e2e.mjs), and the run's canary checks that an outside request from Chrome lands here.
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

/** @param {string} [log] a file each refused attempt is also appended to, for a process that cannot see `attempts` */
export async function startRefusingProxy(log) {
  const attempts = [];
  const record = (via, host) => {
    const line = `${via} ${String(host ?? "?").replace(/:\d+$/, "")}`;
    attempts.push(line);
    if (log) {
      try {
        appendFileSync(log, `${line}\n`);
      } catch {
        // best effort; the request is refused either way
      }
    }
  };
  const server = createServer((req, res) => {
    let host = req.headers.host;
    try {
      host = new URL(req.url).host || host;
    } catch {
      // a relative URL: keep the Host header
    }
    record("http", host);
    res.writeHead(403, { "content-type": "text/plain", connection: "close" }).end("e2e isolation: outside request refused");
  });
  server.on("connect", (req, socket) => {
    record("connect", req.url);
    socket.on("error", () => undefined);
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    address: `127.0.0.1:${port}`,
    attempts,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
