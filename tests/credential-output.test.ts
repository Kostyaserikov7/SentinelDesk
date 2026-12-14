import { mkdtemp, readFile, readdir, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { publishCredentials } from "../backend/src/credential-output.js";

test("публикация внешнего файла сохраняет предыдущий набор при сбое операции", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sentineldesk-output-"));
  const file = join(directory, "fixture.json");
  try {
    await publishCredentials(file, { fixture: "previous" }, async () => {});
    await expect(publishCredentials(file, { fixture: "new" }, async () => {
      throw new Error("planned fixture failure");
    })).rejects.toThrow("planned fixture failure");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ fixture: "previous" });
    expect(await readdir(directory)).toEqual(["fixture.json"]);
    await publishCredentials(file, { fixture: "replacement" }, async () => {});
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ fixture: "replacement" });
  } finally {
    for (const name of await readdir(directory)) await unlink(join(directory, name));
    await rmdir(directory);
  }
});

test("публикация отклоняет путь в дереве проекта до изменения данных", async () => {
  const update = vi.fn(async () => {});
  await expect(publishCredentials(resolve("tests", "unused.json"), { fixture: true }, update))
    .rejects.toThrow("вне дерева проекта");
  expect(update).not.toHaveBeenCalled();
});
