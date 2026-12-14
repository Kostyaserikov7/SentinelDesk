import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { get as http } from "node:http";
import { get as https } from "node:https";
import { join } from "node:path";

function response(connect, options) {
  return new Promise((resolve, reject) => {
    const req = connect({ ...options, timeout: 7000 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.once("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.once("error", reject);
    req.once("timeout", () => req.destroy(new Error("Transport request timed out for " + options.path)));
  });
}

const origin = new URL(process.env.PUBLIC_ORIGIN);
const edge = {
  hostname: "127.0.0.1", servername: origin.hostname, port: origin.port,
  headers: { Host: origin.host }, ca: readFileSync(join(process.env.DESK_TLS_DIR, "server.crt")),
};
if (process.argv.includes("--expect-unavailable")) {
  const { status, headers, body } = await response(https, { ...edge, path: "/api/session" });
  assert.equal(status, 503);
  assert.equal(headers["cache-control"], "no-store");
  assert.match(headers["content-security-policy"], /object-src 'none'/);
  assert.equal(headers["x-frame-options"], "DENY");
  assert.equal(headers["cross-origin-opener-policy"], "same-origin");
  assert.equal(headers["strict-transport-security"], "max-age=31536000");
  const { error } = JSON.parse(body);
  assert.equal(error.code, "UPSTREAM_UNAVAILABLE");
  assert.equal(error.requestId, headers["x-request-id"]);
  console.log("Proxy 503 carries the security policy and correlated error JSON.");
} else {
  const load = (file) => readFileSync(join(process.env.APP_TLS_DIR, file));
  const internal = { hostname: "127.0.0.1", port: Number(process.env.APP_PORT ?? 3080), path: "/api/ready" };
  const authenticated = {
    ...internal, ca: load("ca.crt"), servername: "sentineldesk-api.internal",
    cert: load("health.crt"), key: load("health.key"),
  };
  assert.equal((await response(https, authenticated)).status, 200);
  await assert.rejects(response(http, internal), { code: "ECONNRESET" });
  await assert.rejects(response(https, { ...internal, ca: authenticated.ca, servername: authenticated.servername }));
  assert.equal((await response(https, { ...authenticated, path: "/api/session" })).status, 404);
  assert.equal((await response(https, { ...edge, path: "/api/ready" })).status, 404);
  assert.equal((await response(https, { ...edge, path: "/api/ready/?check=1" })).status, 404);
  assert.equal((await response(https, { ...edge, path: "/api/session" })).status, 200);
  console.log("Internal mTLS, service readiness, HTTPS proxy and rejection of unauthenticated access verified.");
}
