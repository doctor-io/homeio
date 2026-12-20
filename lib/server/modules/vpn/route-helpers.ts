import "server-only";

import { NextResponse } from "next/server";
import { serverEnv } from "@/lib/server/env";
import type { ApiActionOptions } from "@/lib/server/http/api-route";
import { VpnError } from "@/lib/server/modules/vpn/config";

/** handleApiAction options for a VPN route: VpnError answers with its own status. */
export const vpnAction = (action: string): ApiActionOptions => ({
  action: `vpn.${action}`,
  failure: "The VPN request failed on this server",
  failureCode: "internal_error",
  knownErrors: [VpnError],
});

/** Runs the service call (refused in demo mode) and answers {data}, or passes a Response through. */
export async function vpnJson(run: () => Promise<unknown>) {
  if (serverEnv.DEMO_MODE) throw new VpnError("The VPN is not available in demo mode.", 404, "demo");
  const result = await run();
  return result instanceof Response ? result : NextResponse.json({ data: result ?? null });
}

export const readBody = async (request: Request) => (await request.json().catch(() => ({}))) as Record<string, unknown>;
