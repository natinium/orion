import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Orion — Deterministic Full-Stack Application Platform",
  description:
    "Orion compiles composable blueprints into reproducible Next.js applications and verifies them with a built-in security engine.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-neutral-950 font-sans text-neutral-200 antialiased">{children}</body>
    </html>
  );
}
