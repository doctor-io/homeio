import { NextResponse } from "next/server";
import { z } from "zod";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { performHostServiceAction, HostServiceError } from "@/lib/server/modules/system/system-services";
import { SERVICE_ACTIONS } from "@/lib/shared/contracts/system-services";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";

export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };
const schema = z.object({ unit: z.string().min(1).max(255), action: z.enum(SERVICE_ACTIONS), confirmed: z.literal(true) }).strict();

export async function POST(request: Request) {
  const auth = await requireElevatedSession(request);
  if (auth.response) return auth.response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !request.headers.get("content-type")?.startsWith("application/json")) {
    return NextResponse.json({ error: "Choose and confirm a valid service action.", code: "invalid_action" }, { status: 400, headers });
  }
  const requestId = createRequestId();
  try {
    const data = await performHostServiceAction(parsed.data);
    logServerAction({ layer: "api", action: "system.services.action", status: "success", requestId, meta: { userId: auth.session.userId, unit: parsed.data.unit, serviceAction: parsed.data.action } });
    return NextResponse.json({ data }, { headers });
  } catch (error) {
    logServerAction({ layer: "api", action: "system.services.action", status: "error", requestId, meta: { userId: auth.session.userId, serviceAction: parsed.data.action } });
    if (error instanceof HostServiceError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode, headers });
    return NextResponse.json({ error: "Could not confirm the service action." }, { status: 500, headers });
  }
}
