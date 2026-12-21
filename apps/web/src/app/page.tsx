const PILLARS = [
  {
    title: "Schema-driven compiler",
    body: "Composable blueprints compile into reproducible Next.js applications through a virtual filesystem with guardrailed writes.",
  },
  {
    title: "Built-in verification",
    body: "A security engine lints, typechecks, and probes every generated workspace, so the checks pass before you ship.",
  },
  {
    title: "AI-native control plane",
    body: "A CLI, terminal harness, and MCP surface designed equally for humans and external coding agents.",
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

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-6">
      <header className="flex items-center justify-between border-b border-neutral-800 py-5">
        <span className="text-sm font-semibold tracking-tight text-neutral-100">orion</span>
        <a
          className="text-sm text-neutral-400 transition-colors hover:text-neutral-100"
          href="https://github.com/natinium/orion"
          rel="noreferrer"
          target="_blank"
        >
          GitHub
        </a>
      </header>

      <section className="flex flex-col items-start gap-6 border-b border-neutral-800 py-24">
        <p className="text-sm font-medium uppercase tracking-widest text-neutral-500">
          v0.1.0 — early development
        </p>
        <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-neutral-50 sm:text-5xl">
          Deterministic full-stack application platform
        </h1>
        <p className="max-w-2xl text-base leading-relaxed text-neutral-400">
          Orion compiles opinionated, composable blueprints into reproducible Next.js applications,
          verifies them with a built-in security engine, and speaks natively to humans and coding
          agents alike.
        </p>
        <a
          className="rounded-md bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-950 transition-colors hover:bg-white"
          href="https://github.com/natinium/orion"
          rel="noreferrer"
          target="_blank"
        >
          Star on GitHub
        </a>
      </section>

      <section className="grid gap-10 border-b border-neutral-800 py-16 sm:grid-cols-3">
        {PILLARS.map((pillar) => (
          <div className="flex flex-col gap-3" key={pillar.title}>
            <h2 className="text-sm font-semibold text-neutral-100">{pillar.title}</h2>
            <p className="text-sm leading-relaxed text-neutral-400">{pillar.body}</p>
          </div>
        ))}
      </section>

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
