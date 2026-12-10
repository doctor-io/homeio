import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { addWakeDevice, listWakeDevices, removeWakeDevice, WakeError } from "@/lib/server/modules/system/wake-on-lan";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** GET /api/v1/system/wake-devices — the computers "Wake PC" can wake. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await listWakeDevices() }, { headers: NO_STORE });
}

/** POST { name, mac } — save a computer. */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const body = (await request.json().catch(() => ({}))) as { name?: unknown; mac?: unknown };
  try {
    const data = await addWakeDevice({ name: String(body.name ?? ""), mac: String(body.mac ?? "") });
    return NextResponse.json({ data }, { status: 201, headers: NO_STORE });
  } catch (error) {
    if (error instanceof WakeError) return NextResponse.json({ error: error.message, code: "validation_error" }, { status: 400 });
    throw error;
  }
}

/** DELETE ?id= — forget a computer. */
export async function DELETE(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const id = new URL(request.url).searchParams.get("id") ?? "";
  await removeWakeDevice(id);
  return NextResponse.json({ data: { ok: true } }, { headers: NO_STORE });
}
