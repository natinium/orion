import { OrionQueryProvider } from "@orionstack/next/client";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  description:
    "Orion reference Next.js application: deterministic DAL, Better Auth, oRPC, AI SDK 7, MCP 2025-11-25.",
  title: "Orion Reference",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <OrionQueryProvider>
          <NuqsAdapter>{children}</NuqsAdapter>
        </OrionQueryProvider>
      </body>
    </html>
  );
}
