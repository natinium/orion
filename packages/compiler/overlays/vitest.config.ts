import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Base template test runner. Everything renders in jsdom — the base ships
 * no server modules, so one clean environment covers the whole canvas.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    // Radix <Select>/<Tabs> need ResizeObserver + matchMedia polyfills in
    // jsdom (Task 10E STEP 3) — the setup file also loads jest-dom matchers.
    setupFiles: ["./vitest.setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    env: {
      NODE_ENV: "test",
    },
  },
});
