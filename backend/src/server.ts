import { readFile } from "node:fs/promises";
import { createServer } from "node:https";
import { isIP } from "node:net";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { createApp } from "./app.js";
import { readConfig } from "./config.js";
import { singleHeader } from "./http.js";
import { setupTechnicalLog } from "./technical-log.js";

const [major, minor, patch] = process.versions.node.split(".").map((part) => Number.parseInt(part, 10));
const nodeHasBrotliFix = major === 22
  ? minor > 23 || (minor === 23 && patch >= 4)
  : major === 24
    ? minor > 22 || (minor === 22 && patch >= 1)
    : major === 26
      ? minor > 12 || (minor === 12 && patch >= 1)
      : major > 26;
if (!nodeHasBrotliFix) {
  throw new Error("Требуется Node.js с исправлением CVE-2026-111497: 22.23.4, 24.22.1 или 26.12.1.");
}

const config = readConfig();
const directory = process.env.APP_TLS_DIR;
if (!directory) throw new Error("Укажите внешний каталог APP_TLS_DIR.");
const [ca, cert, key] = await Promise.all(["ca.crt", "server.crt", "server.key"].map((file) => readFile(join(directory, file))));
await setupTechnicalLog(process.env.TECH_LOG_DIR);
const application = createApp(config);
const publicHostname = new URL(config.PUBLIC_ORIGIN).hostname;
const ciphers = [
  "TLS_AES_128_GCM_SHA256", "TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256", "ECDHE-RSA-AES256-GCM-SHA384", "ECDHE-RSA-CHACHA20-POLY1305",
].join(":");
const server = createServer({
  ca, cert, key, ciphers, minVersion: "TLSv1.2", requestCert: true, rejectUnauthorized: true,
}, (req, res) => {
  const socket = req.socket as TLSSocket;
  const client = socket.authorized ? socket.getPeerCertificate().subject?.CN : undefined;
  const source = singleHeader(req, "x-forwarded-for");
  const proxy = client === "sentineldesk-proxy" &&
    socket.remoteAddress?.replace(/^::ffff:/, "") === config.APP_PROXY_IP &&
    typeof source === "string" && isIP(source) !== 0 &&
    singleHeader(req, "x-forwarded-proto") === "https" &&
    singleHeader(req, "x-forwarded-host") === publicHostname &&
    singleHeader(req, "host") === publicHostname &&
    req.headers["x-forwarded-port"] === undefined && req.headers.forwarded === undefined;
  const probe = client === "sentineldesk-health" && req.method === "GET" && req.url === "/api/ready";
  const readiness = /^\/api\/ready\/?(?:\?.*)?$/i.test(req.url ?? "");
  if ((proxy && !readiness) || probe) {
    application.app(req, res);
    return;
  }
  res.writeHead(404, { "Cache-Control": "no-store" }).end();
});
server.listen(config.APP_PORT, config.APP_HOST, () => {
  console.log("SentinelDesk API listening on " + config.APP_HOST + ":" + config.APP_PORT);
});
server.requestTimeout = 15_000;
server.headersTimeout = 10_000;
server.maxConnections = 150;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => server.close(() => void application.close()));
}
