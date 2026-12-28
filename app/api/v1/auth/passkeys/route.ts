import { NextResponse } from "next/server";
import { z } from "zod";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { registrationResponseSchema, readAuthJson, isPasskeyJsonRequest } from "@/lib/server/modules/auth/passkey-input";
import { logServerAction } from "@/lib/server/logging/logger";
import { getSessionTokenFromRequest, requireApiSession } from "@/lib/server/modules/auth/api";
import { listPasskeys, passkeyRegistrationOptions, finishPasskeyRegistration, removePasskey, PasskeyError } from "@/lib/server/modules/auth/passkey-service";

export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };
const credentials = { password: z.string().min(1).max(256), code: z.string().regex(/^\d{6}$/) };
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("options"), ...credentials, label: z.string().trim().min(1).max(80), origin: z.string().min(1).max(512) }),
  z.object({ action: z.literal("verify"), response: registrationResponseSchema }),
  z.object({ action: z.literal("remove"), ...credentials, id: z.string().min(1).max(2048) }),
]);
export async function GET(request: Request) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  try { return NextResponse.json({ data: await listPasskeys(auth.session.userId) }, { headers }); }
  catch {
    logServerAction({ layer: "api", action: "auth.passkeys.list", status: "error", level: "error", message: "Could not list passkeys" });
    return NextResponse.json({ error: "Could not list passkeys" }, { status: 500, headers });
  }
}
export async function POST(request: Request) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  const token = getSessionTokenFromRequest(request);
  if (!token) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  if (!isPasskeyJsonRequest(request)) return NextResponse.json({ error: "Invalid request" }, { status: 400, headers });
  let parsed;
  try { parsed = schema.safeParse(await readAuthJson(request)); } catch { /* invalid JSON */ }
  if (!parsed?.success) return NextResponse.json({ error: "Invalid request" }, { status: 400, headers });
  try {
    const { data } = parsed;
    if (data.action === "options") return NextResponse.json({ data: await passkeyRegistrationOptions(request, auth.session.userId, token, data) }, { headers });
    if (data.action === "verify") await finishPasskeyRegistration(request, auth.session.userId, token, data.response as RegistrationResponseJSON);
    else await removePasskey(request, auth.session.userId, data);
    return NextResponse.json({ data: await listPasskeys(auth.session.userId) }, { headers });
  } catch (error) {
    if (!(error instanceof PasskeyError)) logServerAction({ layer: "api", action: "auth.passkeys.manage", status: "error", level: "error", message: "Passkey operation failed" });
    return NextResponse.json({ error: error instanceof PasskeyError ? error.message : "Passkey operation failed" }, { status: error instanceof PasskeyError ? error.status : 500, headers });
  }
}
