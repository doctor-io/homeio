import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { cancelUnusedHaInvitation, issueHaJoinCode, pendingHaPeer } from "@/lib/server/modules/ha/service";
import { ClusterStateError } from "@/lib/server/modules/ha/state";
import { HaActionError } from "@/lib/server/modules/ha/action-error";

export const runtime = "nodejs";

function failure(err: unknown, requestId: string, action: string) {
  if (err instanceof HaActionError) {
    logServerAction({ level: "error", layer: "api", action, status: "error", requestId, message: err.message });
    return NextResponse.json({ error: err.message, fields: err.fields, code: "ha_field_error" }, { status: err.status });
  }
  const conflict = err instanceof ClusterStateError;
  logServerAction({ level: "error", layer: "api", action, status: "error", requestId, message: "HA join-code operation failed", error: conflict ? undefined : err });
  return NextResponse.json(
    { error: conflict ? "That HA operation is not available in the current state" : "HA operation failed", code: conflict ? "ha_conflict" : "internal_error" },
    { status: conflict ? 409 : 500 },
  );
}

/** Issue a single-use join code for a private LAN/Tailscale endpoint. The
 * code is a short-lived secret returned once to the elevated admin. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = (await request.json().catch(() => null)) as { host?: unknown; port?: unknown } | null;
    const issued = await issueHaJoinCode({ host: body?.host, port: body?.port });
    return NextResponse.json({ data: issued }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return failure(err, requestId, "settings.ha.join-code.issue");
  }
}

export async function GET(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    return NextResponse.json({ data: { pending: await pendingHaPeer() } });
  } catch (err) {
    return failure(err, requestId, "settings.ha.join-code.pending");
  }
}

/** Never cancels a claimed peer or removes cluster membership. */
export async function DELETE(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = await request.json().catch(() => null) as { invitationId?: unknown } | null;
    if (typeof body?.invitationId !== "string") {
      return NextResponse.json({ error: "Invitation ID is required", code: "validation_error" }, { status: 400 });
    }
    await cancelUnusedHaInvitation(body.invitationId);
    return NextResponse.json({ data: { status: "cancelled" } }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return failure(err, requestId, "settings.ha.join-code.cancel");
  }
}
