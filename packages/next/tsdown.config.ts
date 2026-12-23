import { defineConfig } from "tsdown";

/** True for the rolldown directive false positive we intentionally filter. */
function isDirectiveFalsePositive(payload: { code?: string }): boolean {
  return payload.code === "MODULE_LEVEL_DIRECTIVE";
}

export default defineConfig({
  entry: ["src/index.ts", "src/client.ts"],
  format: "esm",
  dts: true,
  // 1:1 output keeps the "use client" directive exactly where authored
  // (dist/client.mjs) without bundler chunking warnings.
  unbundle: true,
  outExtensions: () => ({ js: ".mjs", dts: ".d.mts" }),
  // Rolldown parses even 1:1 (unbundle) outputs and warns that the
  // module-level "use client" directive "may not be preserved when
  // bundling". It IS preserved — verbatim file copy under `unbundle`,
  // asserted by the artifacts test in src/__tests__/directive.test.ts —
  // so the false positive is filtered here instead of spamming every
  // workspace build. Both hook surfaces are covered because the warning
  // is emitted during transform (onLog) and finalize (onwarn).
  inputOptions: {
    onLog(level, log, handler) {
      if (isDirectiveFalsePositive(log)) {
        return;
      }
      handler(level, log);
    },
    onwarn(warning, handler) {
      if (isDirectiveFalsePositive(warning)) {
        return;
      }
      handler(warning);
    },
  },
});
