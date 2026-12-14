import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tests/**/*.test.ts"], testTimeout: 25_000, hookTimeout: 20_000, fileParallelism: false },
});
