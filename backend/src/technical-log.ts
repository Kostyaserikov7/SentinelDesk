import { appendFile, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

const retention = 7 * 24 * 60 * 60_000;
let directory: string | undefined;

async function prune() {
  if (!directory) return;
  const folder = directory;
  const cutoff = new Date(Date.now() - retention).toISOString().slice(0, 10);
  const files = await readdir(folder);
  await Promise.all(files.filter((file) => /^request-\d{4}-\d{2}-\d{2}\.log$/.test(file) && file.slice(8, 18) < cutoff)
    .map((file) => unlink(join(folder, file))));
}

export async function setupTechnicalLog(folder?: string) {
  if (!folder) return;
  await mkdir(folder, { recursive: true, mode: 0o700 });
  directory = folder;
  await prune();
  setInterval(() => { void prune().catch(() => console.error('{"code":"LOG_RETENTION"}')); }, 60 * 60_000).unref();
}

export function technicalLog(code: string, requestId?: string) {
  const timestamp = new Date().toISOString();
  const entry = JSON.stringify({ timestamp, code, requestId });
  if (!directory) { console.error(entry); return; }
  void appendFile(join(directory, "request-" + timestamp.slice(0, 10) + ".log"), entry + "\n", { mode: 0o600 })
    .catch(() => console.error('{"code":"LOG_WRITE"}'));
}
