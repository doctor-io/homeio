import { NextResponse } from "next/server";
import { serverEnv } from "@/lib/server/env";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { discoverHaPeers } from "@/lib/server/modules/ha/discovery";

export const runtime = "nodejs";

/**
 * HA peer discovery for setup (session read): this node's own private
 * addresses plus LAN/Tailscale hosts with the HA port open. A candidate is
 * only "port open" — peer identity is still pinned by the join code.
 */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json(
    { data: await discoverHaPeers({ envHost: serverEnv.HOMEIO_HA_LISTEN_HOST }) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
