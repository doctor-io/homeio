import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { createMachine } from "@/lib/server/modules/machines/create";
import { listMachines, machinesHost } from "@/lib/server/modules/machines/libvirt";
import type { NewMachine } from "@/lib/shared/contracts/machines";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** GET — machines and what this server can give them. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const host = await machinesHost();
  const machines = host.available ? await listMachines() : [];
  return NextResponse.json({ data: { host, machines } }, { headers: NO_STORE });
}

/** POST NewMachine — downloads the system if needed, creates the disk and starts it, in the background. */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const host = await machinesHost();
  if (!host.available) return NextResponse.json({ error: "This server cannot run machines." }, { status: 409 });
  try {
    const machine = await createMachine((await request.json()) as NewMachine, host);
    return NextResponse.json({ data: machine }, { status: 202, headers: NO_STORE });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
