import { NextResponse } from "next/server";
import { requireApiSession, requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { buildAndSaveHaConfig, getHaConfig, saveHaConfig } from "@/lib/server/modules/ha/service";
import { ClusterStateError } from "@/lib/server/modules/ha/state";

export const runtime = "nodejs";

/** Node-local HA peer/dataset configuration. Read: session. Write: elevated. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    return NextResponse.json({ data: await getHaConfig() });
  } catch {
    return NextResponse.json({ error: "HA configuration is unreadable", code: "ha_config_unreadable" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = await request.json().catch(() => null);
    return NextResponse.json({ data: await saveHaConfig(body) });
  } catch (err) {
    const conflict = err instanceof ClusterStateError;
    logServerAction({ level: "error", layer: "api", action: "settings.ha.config.save", status: "error", requestId, message: "HA config save failed", error: conflict ? undefined : err });
    return NextResponse.json(
      { error: conflict ? "Invalid HA configuration for the current state" : "HA operation failed", code: conflict ? "ha_conflict" : "internal_error" },
      { status: conflict ? 409 : 500 },
    );
  }
}

/** Simple operator form: digests computed server-side. Elevated. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = await request.json().catch(() => null);
    return NextResponse.json({ data: await buildAndSaveHaConfig(body as never) });
  } catch (err) {
    const conflict = err instanceof ClusterStateError;
    logServerAction({ level: "error", layer: "api", action: "settings.ha.config.build", status: "error", requestId, message: "HA config build failed", error: conflict ? undefined : err });
    return NextResponse.json(
      { error: conflict ? "Invalid HA configuration for the current state" : "HA operation failed", code: conflict ? "ha_conflict" : "internal_error" },
      { status: conflict ? 409 : 500 },
    );
  }
}
