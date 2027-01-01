import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    setupFiles: ["./test/setup.ts"],
    include: ["**/*.test.ts", "**/*.test.tsx"],
    // .claude/worktrees holds other sessions' checkouts; their tests would run against this one.
    exclude: ["node_modules", ".next", ".claude/**"],
    restoreMocks: true,
    clearMocks: true,
    reporters: ["default", "./test/ci-diagnostic-reporter.ts"],
    // Coverage instrumentation roughly doubles the heavy desktop renders (#64).
    testTimeout: 15000,
    coverage: {
      provider: "v8",
      reporter: ["lcov", "text-summary"],
      reportsDirectory: "./coverage",
      reportOnFailure: true,
      exclude: [
        "node_modules/**",
        ".next/**",
        "dist-server/**",
        "coverage/**",
        "**/*.test.ts",
        "**/*.test.tsx",
        "test/**",
        "drizzle/**",
        "packages/**",
      ],
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
