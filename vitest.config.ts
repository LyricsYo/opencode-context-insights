import { defineConfig } from "vitest/config"

// Specs import src/ directly, never dist/, so the suite needs no build step.
export default defineConfig({
  test: {
    reporters: ["dot"],
    include: ["tests/shared/**/*.spec.ts", "tests/host/**/*.spec.ts", "tests/gui/**/*.spec.ts"],
    environment: "node",
    coverage: {
      provider: "v8",
      include: [
        "src/shared/**/*.ts",
        "src/host/**/*.ts",
        "src/gui/colors.ts",
        "src/gui/styleMetrics.ts",
        "src/gui/paging.ts",
        "src/gui/palette.ts",
        "src/gui/overviewZoom.ts",
        "src/gui/panelSupport.ts",
        "src/gui/state.ts",
        "src/gui/trendTicks.ts",
        "src/gui/ribbonLayout.ts",
        "src/gui/milestoneText.ts",
        "src/gui/fleetModel.ts",
      ],
      exclude: ["src/**/*.d.ts"],
      reporter: [["text", { skipFull: true }], "html"],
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
