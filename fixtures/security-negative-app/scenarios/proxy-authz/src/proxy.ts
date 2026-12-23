import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { requireSession } from "@/lib/auth";

export default async function proxy(request: NextRequest) {
  const session = await auth();
  await requireSession(request.headers);
  return NextResponse.next({ request: { headers: request.headers } });
}
