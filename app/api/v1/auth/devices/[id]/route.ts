import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { removeSignedInDevice } from "@/lib/server/modules/auth/devices";
import { AuthError } from "@/lib/server/modules/auth/service";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/** DELETE /api/v1/auth/devices/:id — signs that device out. */
export async function DELETE(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { id } = await context.params;
  try {
    await removeSignedInDevice(apiSession.session.userId, id, apiSession.session.sessionId);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.statusCode });
    throw error;
  }
}
