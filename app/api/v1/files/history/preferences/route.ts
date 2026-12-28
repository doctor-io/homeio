import { NextResponse } from "next/server";
import { z } from "zod";
import { handleApiAction } from "@/lib/server/http/api-route";
import { FileHistoryError, parseHistorySettings, settingsSchema } from "@/lib/server/modules/files/file-history-policy";
import { readHistoryPreferences, updateHistoryPreferences } from "@/lib/server/modules/files/file-history-repository";

export const runtime = "nodejs";
const noStore = { headers: { "Cache-Control": "no-store" } };
const options = { failure: "Could not read or save version history settings.", knownErrors: [FileHistoryError] };
const schema = z.object({ settings: settingsSchema, confirmed: z.boolean() }).strict();

export async function GET(request: Request) {
  return handleApiAction(request, { ...options, action: "files.history.preferences.get" }, async ({ session }) => NextResponse.json({ data: await readHistoryPreferences(session.userId) }, noStore));
}
export async function PUT(request: Request) {
  return handleApiAction(request, { ...options, action: "files.history.preferences.put" }, async ({ session }) => {
    const input = schema.safeParse(await request.json().catch(() => null));
    if (!input.success || !request.headers.get("content-type")?.startsWith("application/json")) throw new FileHistoryError("Choose valid version history settings.", "invalid_settings", 400);
    return NextResponse.json({ data: await updateHistoryPreferences(session.userId, parseHistorySettings(input.data.settings), input.data.confirmed) }, noStore);
  });
}
