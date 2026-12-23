import { NextResponse } from "next/server";
import { serverEnv } from "@/lib/server/env";
import { CROSS_ORIGIN_ERROR, isSameOriginRequest } from "@/lib/server/http/same-origin";
import { requireApiSession } from "@/lib/server/modules/auth/api";

export const runtime = "nodejs";

/**
 * nginx streams file uploads straight to the Go upload server, so they never
 * reach this app's middleware. Before sending a body there, nginx asks this
 * route (`auth_request`): the session is checked against the database, so a
 * logged-out or revoked cookie is refused, and demo mode blocks uploads like
 * every other write. This request is a GET whatever the upload was, so the
 * origin check of proxy.ts is repeated here. A 2xx lets the upload through; 401 and 403 go back to the
 * visitor.
 */
export async function GET(request: Request) {
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_ERROR, { status: 403 });
  }

  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  if (serverEnv.DEMO_MODE) {
    return NextResponse.json(
      { error: "This action is not available in demo mode." },
      { status: 403 },
    );
  }

  return new NextResponse(null, { status: 204 });
}
