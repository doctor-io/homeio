import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import { grantHaAutoSetupConsent } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/**
 * Allow automatic setup on this (backup) computer after pairing (elevated):
 * the recovery path for a computer that joined without automatic-setup
 * consent. Records the grant on this computer and starts its setup
 * listener; the main computer can then finish setup from its step 2 by
 * entering this computer's address. Consent is only ever granted here, by
 * this computer's admin — never inferred by the main computer.
 */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    return NextResponse.json(
      { data: await grantHaAutoSetupConsent() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.setup-consent",
      operation: "Allowing automatic setup", requestId,
    });
  }
}
