import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { testWebhook, WebhookError } from "@/lib/server/modules/notifications/webhooks";

export const runtime = "nodejs";

/** POST { url, format } — sends a sample, saved or not, and says what the address answered. */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    await testWebhook(await request.json().catch(() => ({})));
    return NextResponse.json({ data: { delivered: true } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof WebhookError ? error.message : "Could not send the test";
    return NextResponse.json({ error: message, code: "delivery_failed" }, { status: 502 });
  }
}
