import { readFileSync } from "node:fs";
import { request } from "node:https";
import { join } from "node:path";

try {
  const directory = process.env.APP_TLS_DIR;
  const probe = request({
    hostname: "127.0.0.1",
    port: Number(process.env.APP_PORT ?? 3080),
    path: "/api/ready",
    servername: "sentineldesk-api.internal",
    ca: readFileSync(join(directory, "ca.crt")),
    cert: readFileSync(join(directory, "health.crt")),
    key: readFileSync(join(directory, "health.key")),
    timeout: 2000,
  }, (response) => {
    response.resume();
    response.once("end", () => { if (response.statusCode !== 200) process.exitCode = 1; });
  });
  probe.once("timeout", () => probe.destroy());
  probe.once("error", () => { process.exitCode = 1; });
  probe.end();
} catch {
  process.exitCode = 1;
}
