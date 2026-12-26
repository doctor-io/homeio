import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { serverEnv } from "@/lib/server/env";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import {
  RemoteAccessError,
  disableRemoteAccess,
  enableRemoteAccess,
  getRemoteAccessStatus,
  restartRemoteAccess,
  setRemoteAccessApps,
  setRemoteAppAccess,
} from "@/lib/server/modules/remote-access/service";

export const runtime = "nodejs";

async function handle(request: Request, action: string, run: () => Promise<unknown>) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    return NextResponse.json({ data: await run() });
  } catch (err) {
    if (err instanceof RemoteAccessError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    logServerAction({ level: "error", layer: "api", action: `settings.remote-access.${action}`, status: "error", requestId: createRequestId(), message: "Remote access failed", error: err });
    return NextResponse.json({ error: "Remote access failed on this server", code: "internal_error" }, { status: 500 });
  }
}

export const GET = (request: Request) =>
  handle(request, "get", () => {
    if (serverEnv.DEMO_MODE) throw new RemoteAccessError("Remote access is not available in demo mode.", 404, "demo");
    return getRemoteAccessStatus();
  });

/** Turn on with {name}. */
export const POST = (request: Request) =>
  handle(request, "enable", async () => {
    const body = (await request.json().catch(() => ({}))) as { name?: unknown };
    return enableRemoteAccess(typeof body.name === "string" ? body.name.trim().toLowerCase() : "");
  });

/** "Try now": recreate the tunnel. */
export const PUT = (request: Request) => handle(request, "restart", restartRemoteAccess);

/** The apps opened from outside, as {apps: appId[]}, or who may open one of them, as {appId, access}. */
export const PATCH = (request: Request) =>
  handle(request, "apps", async () => {
    const body = (await request.json().catch(() => ({}))) as { apps?: unknown; appId?: unknown; access?: unknown };
    if (typeof body.appId === "string") {
      if (body.access !== "anyone" && body.access !== "signed-in") throw new RemoteAccessError("Unknown access rule.");
      return setRemoteAppAccess(body.appId, body.access);
    }
    return setRemoteAccessApps(Array.isArray(body.apps) ? body.apps : []);
  });

export const DELETE = (request: Request) => handle(request, "disable", disableRemoteAccess);
