import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";

const apiKeys = [
  "DATABASE_URL", "PUBLIC_ORIGIN", "SESSION_SECRET", "TOTP_KEY", "TOTP_KEYS", "TOTP_ACTIVE_KID",
  "TOTP_READ_LEGACY", "DEMO_MODE", "APP_HOST", "APP_PORT", "APP_PROXY_IP", "TECH_LOG_DIR", "APP_TLS_DIR",
  "SystemRoot", "TEMP", "TMP",
];
const [server, cwd, outFile, errorFile] = process.argv.slice(2);
const env = Object.fromEntries(apiKeys.filter((key) => process.env[key] !== undefined)
  .map((key) => [key, process.env[key]]));
// Node automatically forwards several Windows platform variables and its coverage setting.
for (const key of ["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "PATH", "SYSTEMDRIVE", "USERDOMAIN",
  "USERNAME", "USERPROFILE", "WINDIR", "NODE_V8_COVERAGE"]) delete process.env[key];
const out = openSync(outFile, "a");
try {
  const err = openSync(errorFile, "a");
  try {
    const child = spawn(process.execPath, [server], { cwd, env, detached: true, windowsHide: true, stdio: ["ignore", out, err] });
    await once(child, "spawn");
    child.unref();
    console.log(child.pid);
  } finally { closeSync(err); }
} finally { closeSync(out); }
