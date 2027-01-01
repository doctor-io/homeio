import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import {
  acceptHaAdmission, acknowledgeHaAdmission, approveHaPeer, buildHaEvidence,
  discardHaPendingCheckpoint,
} from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/**
 * Expert approval flow, elevated admin only. The admin carries signed
 * check results between computers; every step re-checks signatures,
 * freshness and scope locally, so the transfer channel does not need to
 * be trusted. Actions: build-evidence | approve (main) | accept (backup) |
 * acknowledge (main) | discard-pending (recovery).
 */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body.action !== "string") {
      return NextResponse.json(
        { error: "Choose an expert approval step first.", code: "validation_error" },
        { status: 400 },
      );
    }
    switch (body.action) {
      case "build-evidence":
        return NextResponse.json({ data: buildHaEvidence(body as never) });
      case "approve":
        return NextResponse.json({ data: {
          receipt: await approveHaPeer(body as never),
        } });
      case "accept":
        return NextResponse.json({ data: {
          acknowledgment: await acceptHaAdmission(body as never),
        } });
      case "acknowledge":
        await acknowledgeHaAdmission(body as never);
        return NextResponse.json({ data: { acknowledged: true } });
      case "discard-pending":
        await discardHaPendingCheckpoint();
        return NextResponse.json({ data: { discarded: true } });
      default:
        return NextResponse.json(
          { error: "That expert approval step is not known.", code: "validation_error" },
          { status: 400 },
        );
    }
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.admission", operation: "Approving the backup computer", requestId,
    });
  }
}
