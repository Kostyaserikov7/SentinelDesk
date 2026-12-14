import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";

test("нативный дочерний процесс получает только разрешённые переменные", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sentinel-env-"));
  const child = join(directory, "child.mjs");
  const seen = join(directory, "keys.json");
  await writeFile(child, "import { writeFileSync } from 'node:fs'; writeFileSync('keys.json', JSON.stringify(Object.keys(process.env)));");
  const launcher = fileURLToPath(new URL("../ops/native-api.mjs", import.meta.url));
  await promisify(execFile)(process.execPath, [launcher, child, directory, join(directory, "out"), join(directory, "err")], {
    env: { ...process.env, DATABASE_URL: "fixture", DB_ROOT_PASSWORD: "fixture", MIGRATION_DATABASE_URL: "fixture",
      TEST_DATABASE_URL: "fixture", TEST_MIGRATION_DATABASE_URL: "fixture", APP_PASSWORD: "fixture",
      MIGRATE_PASSWORD: "fixture", DB_TEST_APP_PASSWORD: "fixture", DB_MAIN_MIGRATE_PASSWORD: "fixture",
      AWS_SECRET_ACCESS_KEY: "fixture" },
  });
  const allowed = /^(DATABASE_URL|PUBLIC_ORIGIN|SESSION_SECRET|TOTP_KEY|TOTP_KEYS|TOTP_ACTIVE_KID|TOTP_READ_LEGACY|DEMO_MODE|APP_HOST|APP_PORT|APP_PROXY_IP|TECH_LOG_DIR|APP_TLS_DIR|SYSTEMROOT|TEMP|TMP)$/i;
  await expect.poll(async () => JSON.parse(await readFile(seen, "utf8"))).toContain("DATABASE_URL");
  const keys: string[] = JSON.parse(await readFile(seen, "utf8"));
  expect(keys.filter((name) => !allowed.test(name))).toEqual([]);
});
