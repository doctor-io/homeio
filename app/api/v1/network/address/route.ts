import { NextResponse } from "next/server";
import { requireApiSession, requireElevatedSession } from "@/lib/server/modules/auth/api";
import { checkFixedAddress, FixedAddressError } from "@/lib/server/modules/network/fixed-address";
import { getIpv4FromHelper, isNetworkHelperUnavailableError, setIpv4FromHelper } from "@/lib/server/modules/network/helper-client";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

function unavailable(error: unknown) {
  if (isNetworkHelperUnavailableError(error)) {
    return NextResponse.json({ error: "Homeio cannot change the network here (no NetworkManager helper)", code: "helper_unavailable" }, { status: 503 });
  }
  return NextResponse.json({ error: error instanceof Error ? error.message : "The network could not be read", code: "network_error" }, { status: 500 });
}

/** GET — how the address is set now. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    return NextResponse.json({ data: await getIpv4FromHelper() }, { headers: NO_STORE });
  } catch (error) {
    return unavailable(error);
  }
}

/**
 * PUT { fixed: { address, prefix, gateway, dns } | null } — needs the password again.
 * Answers with a checkpoint: NetworkManager undoes the change by itself unless
 * POST /confirm arrives within the time it gives.
 */
export async function PUT(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const body = (await request.json().catch(() => ({}))) as { fixed?: unknown };
  try {
    const fixed = body.fixed ? checkFixedAddress(body.fixed as Record<string, never>) : null;
    return NextResponse.json({ data: await setIpv4FromHelper(fixed) }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof FixedAddressError) return NextResponse.json({ error: error.message, code: "validation_error" }, { status: 400 });
    return unavailable(error);
  }
}
