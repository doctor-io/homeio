import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { PushError, readPushStatus, registerDevice, removeDevice, updateDevice } from "@/lib/server/modules/notifications/push";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;
const failed = (error: unknown) => {
  if (error instanceof PushError) return NextResponse.json({ error: error.message, code: "push_error" }, { status: error.status, headers: NO_STORE });
  throw error;
};

/** The plan on homeio.me and the phones that get push. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await readPushStatus() }, { headers: NO_STORE });
}

/** POST { token, name, showContent? }: this phone gets push (same token = update). */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    return NextResponse.json({ data: await registerDevice(await request.json().catch(() => ({}))) }, { status: 201, headers: NO_STORE });
  } catch (error) {
    return failed(error);
  }
}

/** PATCH ?id= { showContent } */
export async function PATCH(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    const id = new URL(request.url).searchParams.get("id") ?? "";
    return NextResponse.json({ data: await updateDevice(id, await request.json().catch(() => ({}))) }, { headers: NO_STORE });
  } catch (error) {
    return failed(error);
  }
}

/** DELETE ?id= : that phone stops getting push. */
export async function DELETE(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  await removeDevice(new URL(request.url).searchParams.get("id") ?? "");
  return NextResponse.json({ data: { ok: true } }, { headers: NO_STORE });
}
