import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts", "src/bin.ts"],
  format: "esm",
  dts: true,
  banner: "#!/usr/bin/env node",
  outExtensions: () => ({ js: ".mjs", dts: ".d.mts" }),
});
