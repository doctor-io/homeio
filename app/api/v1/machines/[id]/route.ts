import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { changeMachine, deleteMachine, knownIds, pending } from "@/lib/server/modules/machines/libvirt";
import type { MachineChanges } from "@/lib/shared/contracts/machines";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

async function known(id: string) {
  return (await knownIds()).includes(id);
}

/** PATCH MachineChanges — processors and memory apply at the next restart; disk, USB and start-with-server at once. */
export async function PATCH(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { id } = await context.params;
  if (!(await known(id))) return NextResponse.json({ error: "No such machine." }, { status: 404 });
  try {
    await changeMachine(id, (await request.json()) as MachineChanges);
    return NextResponse.json({ data: { ok: true } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

/** DELETE — switches it off and deletes it with its disk. A failed creation is just forgotten. */
export async function DELETE(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { id } = await context.params;
  if (pending.get(id)?.state === "failed") {
    pending.delete(id);
    // Failed before libvirt knew it: nothing more to remove.
    if (!(await known(id))) return NextResponse.json({ data: { ok: true } });
  }
  if (!(await known(id))) return NextResponse.json({ error: "No such machine." }, { status: 404 });
  await deleteMachine(id);
  return NextResponse.json({ data: { ok: true } });
}
