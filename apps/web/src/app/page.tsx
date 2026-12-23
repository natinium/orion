import { CopyCommand } from "@/components/copy-command";
import cliBaseline from "../../../../bench/results/cli-baseline.json";
import decisionBaseline from "../../../../bench/results/decision-baseline.json";

/**
 * Orion v0.1.0 launch showcase (Task 08 D4.1) — Vercel-monochrome landing.
 *
 * Benchmark numbers are IMPORTED from the committed baseline files (the same
 * artifacts the bench CI gate compares against) — zero fabricated claims.
 */

interface CliBenchmark {
  readonly id: string;
  readonly label: string;
  readonly mean: number;
  readonly p95: number;
}

interface CliBaseline {
  readonly benchmarks: readonly CliBenchmark[];
  readonly commit: string;
  readonly cpus: number;
  readonly generatedAt: string;
  readonly node: string;
  readonly os: string;
  readonly runs: number;
  readonly tool: string;
  readonly warmups: number;
}

interface DecisionMode {
  readonly accuracy: number;
  readonly p50: number;
  readonly p95: number;
}

interface DecisionBaseline {
  readonly commit: string;
  readonly generatedAt: string;
  readonly model: string;
  readonly node: string;
  readonly os: string;
  readonly results: {
    readonly routing: {
      readonly mock: DecisionMode;
      readonly offline: DecisionMode;
      readonly taskCount: number;
    };
    readonly uiConfig: {
      readonly mock: DecisionMode;
      readonly offline: DecisionMode;
      readonly taskCount: number;
    };
  };
}

const cli = cliBaseline as CliBaseline;
const decision = decisionBaseline as DecisionBaseline;

const ARCHITECTURE = [
  {
    body: "Guardrailed writes through a virtual filesystem: three-pass flush, content-hash conflict classification, append-only env merging, and byte-identical lockfile regeneration on every `orion sync`.",
    title: "VFS guardrails + orion sync",
  },
  {
    body: "One decision interface with three tiers — native provider models → adapter models → offline heuristics. No API keys? Everything still works, deterministically. External agents never wake System 2 planning.",
    title: "DecisionModelV4 3-tier engine",
  },
  {
    body: "`orion check` runs seven AST rules grounded in real CVEs and advisories, a dependency squat-blocklist, and MCP lockfile integrity hashing. Violations exit 4 — a gate, not a review.",
    title: "CVE-grounded security contracts",
  },
  {
    body: "Six deterministic stdio tools (`orion_search`, `orion_schema`, `orion_inspect`, `orion_compile_blueprint`, `orion_sync`, `orion_check`) with AGENTS.md discovery across 19 harnesses. stdout carries only JSON-RPC.",
    title: "Agent-native orion mcp",
  },
];

const PACKAGES = [
  "@orionstack/core",
  "@orionstack/registry",
  "@orionstack/compiler",
  "@orionstack/ai",
  "@orionstack/security",
  "@orionstack/harness",
  "@orionstack/next",
  "@orionstack/testing",
  "@orionstack/cli",
];

function percent(accuracy: number): string {
  return `${(accuracy * 100).toFixed(0)}%`;
}

function ms(value: number): string {
  return value >= 100 ? `${Math.round(value)} ms` : `${value.toFixed(2)} ms`;
}

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-6">
      <header className="flex items-center justify-between border-b border-neutral-800 py-5">
        <span className="text-sm font-semibold tracking-tight text-neutral-100">orion</span>
        <div className="flex items-center gap-5 text-sm text-neutral-400">
          <a className="transition-colors hover:text-neutral-100" href="#benchmarks">
            Benchmarks
          </a>
          <a
            className="transition-colors hover:text-neutral-100"
            href="https://github.com/natinium/orion"
            rel="noreferrer"
            target="_blank"
          >
            GitHub
          </a>
        </div>
      </header>

      {/* Hero */}
      <section className="flex flex-col items-start gap-6 border-b border-neutral-800 py-24">
        <p className="rounded-full border border-neutral-800 px-3 py-1 text-xs font-medium tracking-wide text-neutral-400">
          v0.1.0 · nine packages · publish-ready
        </p>
        <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-neutral-50 sm:text-5xl">
          Deterministic full-stack TypeScript, with an AI-native control plane.
        </h1>
        <p className="max-w-2xl text-base leading-relaxed text-neutral-400">
          Orion scaffolds production-ready Next.js apps, generates schema-driven vertical slices,
          and lets AI agents drive it all through a closed capability registry — every write
          validated, every plan Zod-strict, nothing breaks without API keys.
        </p>
        <div className="flex w-full max-w-2xl flex-col gap-2 pt-2">
          <CopyCommand command="npx @orionstack/cli@latest my-app" comment="scaffold an app" />
          <CopyCommand
            command='orion g feature invoices --fields "title:text,amountCents:integer,status:enum(open|paid)"'
            comment="generate a vertical slice"
          />
          <CopyCommand command="orion check" comment="run the security + quality gate" />
        </div>
      </section>

      {/* Architecture */}
      <section className="border-b border-neutral-800 py-16">
        <h2 className="text-sm font-semibold text-neutral-100">Architecture</h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-neutral-400">
          The same contracts the agent tools see are the contracts your CI sees — there is no side
          channel around the registry.
        </p>
        <div className="mt-8 grid gap-px overflow-hidden rounded-xl border border-neutral-800 bg-neutral-800 sm:grid-cols-2">
          {ARCHITECTURE.map((entry) => (
            <div className="flex flex-col gap-3 bg-neutral-950 p-6" key={entry.title}>
              <h3 className="font-mono text-sm font-medium text-neutral-100">{entry.title}</h3>
              <p className="text-sm leading-relaxed text-neutral-400">{entry.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Benchmarks — committed data only */}
      <section className="border-b border-neutral-800 py-16" id="benchmarks">
        <h2 className="text-sm font-semibold text-neutral-100">Benchmarks</h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-neutral-400">
          Committed baselines from <code className="text-neutral-300">bench/results/</code> — the
          exact files the CI bench gate compares against on every pull request ({">25%"} p95
          regression fails the build).
        </p>

        <div className="mt-8 grid gap-6 lg:grid-cols-2">
          <div className="overflow-hidden rounded-xl border border-neutral-800">
            <div className="border-b border-neutral-800 bg-neutral-900/60 px-4 py-3 text-xs font-medium uppercase tracking-wider text-neutral-400">
              CLI latency · {cli.tool} · {cli.runs} runs · {cli.warmups} warmups
            </div>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-neutral-800 text-left text-xs text-neutral-500">
                  <th className="px-4 py-2 font-medium">command</th>
                  <th className="px-4 py-2 text-right font-medium">mean</th>
                  <th className="px-4 py-2 text-right font-medium">p95</th>
                </tr>
              </thead>
              <tbody>
                {cli.benchmarks.map((benchmark) => (
                  <tr className="border-b border-neutral-800 last:border-0" key={benchmark.id}>
                    <td className="px-4 py-2 font-mono text-xs text-neutral-300">
                      {benchmark.label}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums text-neutral-200">
                      {ms(benchmark.mean)}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums text-neutral-200">
                      {ms(benchmark.p95)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-col gap-6">
            {[
              { key: "routing", label: "Intent routing", data: decision.results.routing },
              { key: "uiConfig", label: "UI configuration", data: decision.results.uiConfig },
            ].map((block) => (
              <div className="overflow-hidden rounded-xl border border-neutral-800" key={block.key}>
                <div className="border-b border-neutral-800 bg-neutral-900/60 px-4 py-3 text-xs font-medium uppercase tracking-wider text-neutral-400">
                  {block.label} · {block.data.taskCount} tasks · decision eval
                </div>
                <div className="grid grid-cols-2 gap-px bg-neutral-800">
                  <div className="bg-neutral-950 p-4">
                    <p className="text-xs text-neutral-500">accuracy (mock model)</p>
                    <p className="mt-1 text-2xl font-semibold tabular-nums text-neutral-100">
                      {percent(block.data.mock.accuracy)}
                    </p>
                    <p className="mt-1 text-xs tabular-nums text-neutral-500">
                      p50 {ms(block.data.mock.p50)} · p95 {ms(block.data.mock.p95)}
                    </p>
                  </div>
                  <div className="bg-neutral-950 p-4">
                    <p className="text-xs text-neutral-500">accuracy (offline heuristic)</p>
                    <p className="mt-1 text-2xl font-semibold tabular-nums text-neutral-100">
                      {percent(block.data.offline.accuracy)}
                    </p>
                    <p className="mt-1 text-xs tabular-nums text-neutral-500">
                      p50 {ms(block.data.offline.p50)} · p95 {ms(block.data.offline.p95)}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <p className="mt-4 text-xs text-neutral-600">
          Environments — cli: {cli.os}, node {cli.node}, {cli.cpus} cpu, commit{" "}
          {cli.commit.slice(0, 7)}, {cli.generatedAt.slice(0, 10)} · decision: {decision.model},
          commit {decision.commit.slice(0, 7)}, {decision.generatedAt.slice(0, 10)}.
        </p>
      </section>

      {/* Packages */}
      <section className="flex flex-col gap-6 py-16">
        <h2 className="text-sm font-semibold text-neutral-100">One platform, nine packages</h2>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {PACKAGES.map((name) => (
            <code
              className="rounded-md border border-neutral-800 bg-neutral-900 px-3 py-2 text-xs text-neutral-300"
              key={name}
            >
              {name}
            </code>
          ))}
        </div>
      </section>

      <footer className="mt-auto flex items-center justify-between border-t border-neutral-800 py-6 text-xs text-neutral-500">
        <span>Copyright (c) 2026 Orion Contributors</span>
        <span>MIT licensed. See TRADEMARK.md for the Orion marks.</span>
      </footer>
    </main>
  );
}
