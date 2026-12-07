import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/framework/test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      // Tout le code du framework est mesuré, y compris un fichier qu'aucun test n'importe.
      include: ["packages/framework/src/**/*.ts"],
      reporter: ["text", "text-summary"],
      reportsDirectory: "coverage",
      // Seuil bloquant : `npm test` échoue si une seule de ces mesures descend sous 100 %.
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
