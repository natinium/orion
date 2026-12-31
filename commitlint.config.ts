import type { UserConfig } from "@commitlint/types";

const config: UserConfig = {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "type-enum": [
      2,
      "always",
      ["feat", "fix", "chore", "docs", "refactor", "test", "perf", "ci", "build", "revert"],
    ],
    "scope-enum": [
      2,
      "always",
      [
        "repo",
        "core",
        "graph",
        "exec",
        "recipes",
        "adapters",
        "registry",
        "compiler",
        "ai",
        "security",
        "harness",
        "next",
        "testing",
        "cli",
        "web",
        "docs",
        "templates",
        "fixtures",
        "bench",
        "ci",
        "deps",
        "prd",
      ],
    ],
    "scope-empty": [2, "never"],
    "subject-case": [2, "never", ["sentence-case", "start-case", "pascal-case", "upper-case"]],
    "header-max-length": [2, "always", 100],
  },
};

export default config;
