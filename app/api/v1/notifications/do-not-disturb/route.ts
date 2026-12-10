import { readDoNotDisturb, writeDoNotDisturb } from "@/lib/server/modules/notifications/do-not-disturb";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { NextResponse } from "next/server";
import { z } from "zod";

export const runtime = "nodejs";

const bodySchema = z.object({ enabled: z.boolean() });

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ enabled: await readDoNotDisturb() });
}

export async function PUT(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Expected { enabled: boolean }" }, { status: 400 });
  await writeDoNotDisturb(parsed.data.enabled);
  return NextResponse.json({ enabled: parsed.data.enabled });
}
