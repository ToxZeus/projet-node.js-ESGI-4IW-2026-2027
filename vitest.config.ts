import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/framework/src/**/*.test.ts"],
  },
});
