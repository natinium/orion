"use client";

import { signOut, useSession } from "@/lib/auth-client";
import Link from "next/link";
import { useRouter } from "next/navigation";

/**
 * Dashboard navigation: current session identity + sign-out. `useSession`
 * reads Better Auth's cached session (cookie cache TTL 5 min).
 */
export function DashboardNav() {
  const router = useRouter();
  const session = useSession();

  async function onSignOut() {
    await signOut();
    router.push("/login");
    router.refresh();
  }

  const name = session.data?.user?.name ?? session.data?.user?.email ?? "signed out";

  return (
    <header className="flex items-center justify-between border-b border-neutral-200 px-6 py-3">
      <Link className="text-sm font-semibold text-neutral-900" href="/todos">
        Orion todos
      </Link>
      <div className="flex items-center gap-3 text-sm text-neutral-500">
        <span>{name}</span>
        <button
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-neutral-50"
          onClick={() => void onSignOut()}
          type="button"
        >
          Sign out
        </button>
      </div>
    </header>
  );
}
