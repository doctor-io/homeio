import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { cancelUnusedHaInvitation, issueHaJoinCode, pendingHaPeer } from "@/lib/server/modules/ha/service";
import { ClusterStateError } from "@/lib/server/modules/ha/state";
import { HaActionError } from "@/lib/server/modules/ha/action-error";

export const runtime = "nodejs";

const OPERATION_LABEL: Record<string, string> = {
  "settings.ha.join-code.issue": "Creating a join code",
  "settings.ha.join-code.pending": "Checking the pending peer",
  "settings.ha.join-code.cancel": "Cancelling the invitation",
};

function failure(err: unknown, requestId: string, action: string) {
  const label = OPERATION_LABEL[action] ?? "That HA operation";
  if (err instanceof HaActionError) {
    // The service message already names the operation, the reason and the
    // next step (e.g. pending-peer check on the standby); pass it through.
    logServerAction({ level: "error", layer: "api", action, status: "error", requestId, message: `${label} failed: ${err.message}` });
    return NextResponse.json(
      { error: err.message, fields: err.fields, code: "ha_field_error", operation: action },
      { status: err.status },
    );
  }
  const conflict = err instanceof ClusterStateError;
  logServerAction({
    level: "error", layer: "api", action, status: "error", requestId,
    message: conflict
      ? `${label} failed: not available in the current HA state (${err.code})`
      : `${label} failed unexpectedly`,
    meta: conflict ? { haCode: err.code } : undefined,
    error: conflict ? undefined : err,
  });
  return NextResponse.json(
    { error: conflict
        ? `${label} is not available in the current HA state. Refresh HA status, check steps 1–2 on the active node, then retry — do not reset either node.`
        : `${label} failed unexpectedly. Refresh HA status on both nodes before retrying; do not reset either node.`,
      code: conflict ? "ha_conflict" : "internal_error", operation: action },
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
