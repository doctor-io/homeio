import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { knownIds, machineAction } from "@/lib/server/modules/machines/libvirt";
import type { MachineAction } from "@/lib/shared/contracts/machines";

export const runtime = "nodejs";

const ACTIONS: MachineAction[] = ["start", "shutdown", "restart", "force-off"];

/** POST { action } — start, shutdown (asks the system), restart, force-off. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { id } = await context.params;
  const { action } = (await request.json().catch(() => ({}))) as { action?: MachineAction };
  if (!action || !ACTIONS.includes(action)) return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  if (!(await knownIds()).includes(id)) return NextResponse.json({ error: "No such machine." }, { status: 404 });
  try {
    await machineAction(id, action);
    return NextResponse.json({ data: { ok: true } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 });
  }
}
