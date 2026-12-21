"use client";

import { createAuthClient } from "better-auth/react";
import { organizationClient } from "better-auth/client/plugins";

/**
 * Client-side Better Auth binding. `baseURL` is omitted so the client talks
 * to its own origin's `/api/auth` (port-agnostic for E2E).
 */
const authClient = createAuthClient({
  plugins: [organizationClient()],
});

export const { signIn, signUp, signOut, useSession } = authClient;
