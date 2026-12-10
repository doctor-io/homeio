import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import {
  RemoteAccessError,
  readAccount,
  signOutAccount,
  startAccountSignIn,
  verifyAccountSignIn,
} from "@/lib/server/modules/remote-access/service";

export const runtime = "nodejs";

type Body = { email?: unknown; code?: unknown };

async function handle(request: Request, run: (body: Body) => Promise<unknown>) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    const body = request.method === "GET" || request.method === "DELETE" ? {} : ((await request.json().catch(() => ({}))) as Body);
    return NextResponse.json({ data: (await run(body)) ?? null });
  } catch (err) {
    if (err instanceof RemoteAccessError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    return NextResponse.json({ error: "homeio.me could not be reached", code: "internal_error" }, { status: 500 });
  }
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The homeio.me account this server is signed in to (null when signed out). */
export const GET = (request: Request) => handle(request, () => readAccount(true));

/** {email}: email a sign-in code. */
export const POST = (request: Request) => handle(request, (body) => startAccountSignIn(text(body.email).toLowerCase()));

/** {email, code}: sign in, creating the account (30-day trial) if it is new. */
export const PUT = (request: Request) => handle(request, (body) => verifyAccountSignIn(text(body.email).toLowerCase(), text(body.code)));

export const DELETE = (request: Request) => handle(request, signOutAccount);
