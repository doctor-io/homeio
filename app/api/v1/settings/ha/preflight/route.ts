import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import {
  getHaAdmissionPreflight, runHaAdmissionPreflight, startHaAdmissionPreflight,
} from "@/lib/server/modules/ha/admission-preflight-service";
import { collectHaPreflight } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };

/**
 * Backup-computer checks, elevated. Two flows share this route:
 * - no action (or "collect"): run this computer's checks for guided setup;
 * - "start" / "exchange" / "status": read-only compatibility exchange;
 *   results never approve a computer by themselves.
 */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = await request.json().catch(() => null) as
      { action?: unknown; config?: unknown; endpoint?: unknown } | null;
    if (body?.action === "start") {
      return NextResponse.json(
        { data: await startHaAdmissionPreflight(body.config, body.endpoint, request.signal) },
        { headers },
      );
    }
    if (body?.action === "exchange") {
      return NextResponse.json(
        { data: await runHaAdmissionPreflight(body.config, request.signal) },
        { headers },
      );
    }
    if (body?.action === "status") {
      return NextResponse.json({ data: await getHaAdmissionPreflight() }, { headers });
    }
    if (body?.action !== undefined && body?.action !== "collect") {
      return NextResponse.json(
        { error: "That check step is not known.", code: "validation_error" },
        { status: 400, headers },
      );
    }
    return NextResponse.json({ data: await collectHaPreflight() }, { headers });
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.preflight",
      operation: "Running the backup-computer checks", requestId, headers,
    });
  }
}
