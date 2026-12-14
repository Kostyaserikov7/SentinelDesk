import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";

const read = (file) => readFile(new URL("../" + file, import.meta.url), "utf8");
const stack = parse(await read("compose.yaml"), { merge: true });
assert.deepEqual(Object.keys(stack.services).filter((name) => stack.services[name].ports), ["nginx"]);
assert(stack.networks.data.internal);
assert.equal(stack.services.backend.environment.TOTP_READ_LEGACY, "${TOTP_READ_LEGACY:-false}");
assert.deepEqual(stack.services.db.networks, ["data"]);
assert(stack.services.backend.depends_on.migrate.condition === "service_completed_successfully");
assert(stack.services.backend.environment.DATABASE_URL.includes("_runtime:"));
assert(stack.services.migrate.environment.DATABASE_URL.includes("_owner:"));
assert.equal(stack.services.migrate.depends_on.provision.condition, "service_completed_successfully");
assert(!Object.keys(stack.services.backend.environment).some((key) => /MIGRATE|DB_ROOT/.test(key)));
assert(stack.services.nginx.networks.edge.ipv4_address === stack.services.backend.environment.APP_PROXY_IP);
for (const service of Object.values(stack.services)) {
  assert(service.mem_limit && service.cpus && service.pids_limit);
}
assert.equal(stack.services.backend.build.target, "runtime");
assert.equal(stack.services.migrate.build.target, "build");
assert.match(stack.services.db.image, /@sha256:[a-f0-9]{64}$/);
assert.match(stack.services.nginx.image, /@sha256:[a-f0-9]{64}$/);
for (const service of Object.values(stack.services)) {
  assert.equal(service.read_only, true);
  assert.deepEqual(service.cap_drop, ["ALL"]);
  assert(service.security_opt.includes("no-new-privileges:true"));
}
const dockerfile = await read("Dockerfile");
assert.match(dockerfile, /^FROM node:22-bookworm-slim@sha256:[a-f0-9]{64} AS base/m);
assert.match(dockerfile, /npm ci --omit=dev --ignore-scripts/);
assert.match(await read(".npmrc"), /^ignore-scripts=true$/m);
assert.match(await read(".npmrc"), /^strict-peer-deps=true$/m);
const manifest = JSON.parse(await read("package.json"));
for (const dependency of Object.values(manifest.dependencies)) assert.match(dependency, /^\d+\.\d+\.\d+$/);
const nginx = await read("ops/nginx.conf");
assert(nginx.includes("X-Forwarded-For $remote_addr;"));
assert(nginx.includes("X-Forwarded-Proto https;"));
assert(nginx.includes("Forwarded \"\";"));
assert(nginx.includes("proxy_pass https://backend:3080;"));
assert(nginx.includes("proxy_ssl_verify on;"));
assert(nginx.includes("ssl_protocols TLSv1.2 TLSv1.3;"));
assert(nginx.includes("ssl_conf_command Ciphersuites"));
assert(nginx.includes("object-src 'none'"));
assert(nginx.includes("add_header Cross-Origin-Resource-Policy same-origin always;"));
assert(nginx.includes("location @service_unavailable"));
assert(nginx.includes("proxy_ssl_certificate_key upstream/client.key;"));
assert.equal(stack.services.backend.environment.APP_TLS_DIR, "/run/desk-transport");
assert.deepEqual(stack.services.backend.healthcheck.test, ["CMD", "node", "ops/health.mjs"]);
assert(stack.services.backend.volumes.some((volume) => volume.target === "/run/desk-transport" && volume.read_only));
console.log("Compose topology, service limits, migration role and Nginx forwarding configuration validated.");
