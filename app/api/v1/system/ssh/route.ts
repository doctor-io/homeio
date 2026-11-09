import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { readSshAccess, setTailnetOnly, SshAccessError } from "@/lib/server/modules/system/ssh-access";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await readSshAccess() }, { headers: NO_STORE });
}

/** PUT { tailnetOnly: boolean } */
export async function PUT(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const body = (await request.json().catch(() => ({}))) as { tailnetOnly?: unknown };
  try {
    return NextResponse.json({ data: await setTailnetOnly(body.tailnetOnly === true) }, { headers: NO_STORE });
  } catch (error) {
    const message = error instanceof SshAccessError ? error.message : "SSH could not be changed";
    return NextResponse.json({ error: message, code: "ssh_error" }, { status: error instanceof SshAccessError ? 400 : 500 });
  }
}
