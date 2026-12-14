import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("контракт различает готовность БД и недоступность API через Nginx", () => {
  const contract = readFileSync(new URL("../ops/contract.md", import.meta.url), "utf8");
  const spec = JSON.parse(readFileSync(new URL("../openapi.json", import.meta.url), "utf8"));
  const readiness = contract.split(/\r?\n/).find((row) => row.startsWith("| GET `/ready` |"));
  expect(readiness).toContain("404");
  for (const status of ["200", "503"]) {
    const example = spec.paths["/ready"].get.responses[status].content["application/json"].example;
    expect(readiness).toContain(status + " `" + JSON.stringify(example) + "`");
  }
  expect(contract).toContain("503 UPSTREAM_UNAVAILABLE");
});
