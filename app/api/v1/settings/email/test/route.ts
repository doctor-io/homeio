import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { EmailError, sendTestEmail } from "@/lib/server/modules/notifications/email";

export const runtime = "nodejs";

/** POST — sends a test to the saved "Send as" address and says what the mail server answered. */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    await sendTestEmail();
    return NextResponse.json({ data: { delivered: true } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof EmailError ? error.message : "Could not send the test email";
    return NextResponse.json({ error: message, code: "delivery_failed" }, { status: 502 });
  }
}
