"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { signIn, signUp } from "@/lib/auth-client";

/**
 * Sign-in / sign-up surface. Offline-safe: talks to `/api/auth` on the same
 * origin, which runs against the local libSQL database.
 */
export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-up");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const result =
        mode === "sign-up"
          ? await signUp.email({ email, password, name: email.split("@")[0] ?? "user" })
          : await signIn.email({ email, password });
      if (result.error) {
        setError(result.error.message ?? "Authentication failed");
        return;
      }
      router.push("/todos");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Authentication failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 px-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          {mode === "sign-up" ? "Create your account" : "Welcome back"}
        </h1>
        <p className="text-sm text-neutral-500">
          {mode === "sign-up"
            ? "Email + password. No social providers, no external calls."
            : "Sign in to manage your todos."}
        </p>
      </div>
      <form className="flex flex-col gap-3" onSubmit={onSubmit}>
        <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="login-email">
          Email
          <input
            autoComplete="email"
            className="h-10 rounded-md border border-neutral-300 px-3 text-sm focus-visible:outline-2 focus-visible:outline-neutral-900"
            id="login-email"
            onChange={(event) => setEmail(event.target.value)}
            required
            type="email"
            value={email}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="login-password">
          Password
          <input
            autoComplete={mode === "sign-up" ? "new-password" : "current-password"}
            className="h-10 rounded-md border border-neutral-300 px-3 text-sm focus-visible:outline-2 focus-visible:outline-neutral-900"
            id="login-password"
            minLength={8}
            onChange={(event) => setPassword(event.target.value)}
            required
            type="password"
            value={password}
          />
        </label>
        {error ? (
          <p className="text-sm text-red-600" role="alert">
            {error}
          </p>
        ) : null}
        <button
          className="h-10 rounded-md bg-neutral-900 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
          disabled={pending}
          type="submit"
        >
          {pending ? "Working…" : mode === "sign-up" ? "Sign up" : "Sign in"}
        </button>
      </form>
      <button
        className="text-sm text-neutral-500 underline hover:text-neutral-700"
        onClick={() => setMode(mode === "sign-up" ? "sign-in" : "sign-up")}
        type="button"
      >
        {mode === "sign-up" ? "Already have an account? Sign in" : "Need an account? Sign up"}
      </button>
      <Link className="text-sm text-neutral-500 underline hover:text-neutral-700" href="/">
        Back to home
      </Link>
    </main>
  );
}
