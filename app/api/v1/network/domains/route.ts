import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { addDomain, DomainError, readDomainsState, removeDomain } from "@/lib/server/modules/network/domains";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await readDomainsState() }, { headers: NO_STORE });
}

/** POST { domain, target: "lan" | "internet" } — starts in the background; GET follows its steps. */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    await addDomain(await request.json().catch(() => ({})));
    return NextResponse.json({ data: await readDomainsState() }, { status: 202, headers: NO_STORE });
  } catch (error) {
    if (error instanceof DomainError) return NextResponse.json({ error: error.message, code: "validation_error" }, { status: 400 });
    throw error;
  }
}

export async function DELETE(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  await removeDomain(new URL(request.url).searchParams.get("domain") ?? "");
  return NextResponse.json({ data: await readDomainsState() }, { headers: NO_STORE });
}
