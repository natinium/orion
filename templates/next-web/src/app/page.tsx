import Link from "next/link";

/**
 * Static landing shell (no cookies, no DB — prerendered at build time).
 */
export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-8 px-6">
      <div className="flex flex-col gap-3">
        <p className="text-xs font-medium tracking-widest text-neutral-400 uppercase">
          Orion reference template
        </p>
        <h1 className="text-4xl font-semibold tracking-tight text-neutral-900">
          Deterministic full-stack, out of the box.
        </h1>
        <p className="text-neutral-600">
          A generated Next.js application with Better Auth sessions, a
          tenant-scoped DAL, oRPC contracts, AI SDK 7 chat and a pinned MCP
          surface. Sign in to manage todos, or inspect the API.
        </p>
      </div>
      <nav aria-label="Primary" className="flex flex-wrap gap-3">
        <Link
          className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800"
          href="/todos"
        >
          Open todos
        </Link>
        <Link
          className="rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-neutral-50"
          href="/login"
        >
          Sign in
        </Link>
        <a
          className="rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-neutral-50"
          href="/api/docs"
        >
          API docs
        </a>
        <a
          className="rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-neutral-50"
          href="/.well-known/mcp.json"
        >
          MCP discovery
        </a>
      </nav>
    </main>
  );
}
