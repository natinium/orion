import Link from "next/link";

const FEATURES = [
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

export default function HomePage() {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col px-6 py-16">
      <p className="text-sm font-medium uppercase tracking-widest text-fd-muted-foreground">
        Documentation
      </p>
      <h1 className="mt-3 text-4xl font-semibold tracking-tight">Orion</h1>
      <p className="mt-4 max-w-2xl text-lg leading-relaxed text-fd-muted-foreground">
        Orion compiles opinionated, composable blueprints into reproducible Next.js applications,
        verifies them with a built-in security engine, and speaks natively to humans and coding
        agents alike.
      </p>
      <div className="mt-6 flex gap-3">
        <Link
          className="rounded-md bg-fd-primary px-4 py-2 text-sm font-medium text-fd-primary-foreground"
          href="/docs"
        >
          Read the docs
        </Link>
        <a
          className="rounded-md border px-4 py-2 text-sm font-medium"
          href="https://github.com/natinium/orion"
          rel="noreferrer"
          target="_blank"
        >
          Source on GitHub
        </a>
      </div>

      <section className="mt-16 grid gap-8 sm:grid-cols-3">
        {FEATURES.map((feature) => (
          <div className="flex flex-col gap-2" key={feature.title}>
            <h2 className="text-sm font-semibold">{feature.title}</h2>
            <p className="text-sm leading-relaxed text-fd-muted-foreground">{feature.body}</p>
          </div>
        ))}
      </section>
    </main>
  );
}
