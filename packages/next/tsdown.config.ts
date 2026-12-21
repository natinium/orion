import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts", "src/client.ts"],
  format: "esm",
  dts: true,
  // 1:1 output keeps the "use client" directive exactly where authored
  // (dist/client.mjs) without bundler chunking warnings.
  unbundle: true,
  outExtensions: () => ({ js: ".mjs", dts: ".d.mts" }),
});
