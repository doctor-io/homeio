import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { addWebhook, listWebhooks, removeWebhook, WebhookError } from "@/lib/server/modules/notifications/webhooks";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await listWebhooks() }, { headers: NO_STORE });
}

/** POST { url, format, categories } */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    const data = await addWebhook(await request.json().catch(() => ({})));
    return NextResponse.json({ data }, { status: 201, headers: NO_STORE });
  } catch (error) {
    if (error instanceof WebhookError) return NextResponse.json({ error: error.message, code: "validation_error" }, { status: 400 });
    throw error;
  }
}

export async function DELETE(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  await removeWebhook(new URL(request.url).searchParams.get("id") ?? "");
  return NextResponse.json({ data: { ok: true } }, { headers: NO_STORE });
}
