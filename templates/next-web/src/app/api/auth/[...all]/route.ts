import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/auth";

/**
 * Better Auth catch-all route: `/api/auth/sign-up/email`, `/sign-in/email`,
 * `/sign-out`, `/get-session`, ... (cookie cache TTL configured in
 * `src/lib/auth.ts`).
 */
const handlers = toNextJsHandler(auth.handler);

export const GET = handlers.GET;
export const POST = handlers.POST;
