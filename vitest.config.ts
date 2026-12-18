import { defineConfig } from "vitest/config"

// Specs import src/ directly, never dist/, so the suite needs no build step.
export default defineConfig({
  test: {
    reporters: ["dot"],
    include: ["tests/shared/**/*.spec.ts", "tests/host/**/*.spec.ts", "tests/gui/**/*.spec.ts"],
    environment: "node",
    coverage: {
      provider: "v8",
      include: ["src/shared/**/*.ts", "src/host/**/*.ts"],
      exclude: ["src/**/*.d.ts", "src/host/analyzer.ts"],
      reporter: [
        ["text", { skipFull: true }],
        "html",
      ],
      reportsDirectory: "./coverage",
      thresholds: {
        perFile: true,
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
})
