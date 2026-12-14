import { randomUUID } from "node:crypto";
import { realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export async function publishCredentials(
  requestedPath: string | undefined, credentials: unknown, update: () => Promise<unknown>,
) {
  if (!requestedPath || !isAbsolute(requestedPath)) throw new Error("Укажите внешний абсолютный путь DESK_DEMO_OUTPUT.");
  const directory = await realpath(dirname(requestedPath));
  const project = await realpath(fileURLToPath(new URL("../../../", import.meta.url)));
  const location = relative(project, directory);
  if (!isAbsolute(location) && location !== ".." && !location.startsWith(".." + sep)) {
    throw new Error("Учётные данные должны храниться вне дерева проекта.");
  }
  const output = join(directory, basename(requestedPath));
  const stage = join(directory, ".pending-" + randomUUID());
  await writeFile(stage, JSON.stringify(credentials, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  let changed = false;
  try {
    await update();
    changed = true;
    await rename(stage, output);
  } finally {
    if (!changed) await rm(stage, { force: true });
  }
}
