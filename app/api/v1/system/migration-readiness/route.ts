import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getMigrationReadiness } from "@/lib/server/modules/system/migration-readiness";
import { MIGRATION_ARCHITECTURES } from "@/lib/shared/contracts/migration-readiness";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  const target = new URL(request.url).searchParams.get("target");
  const architecture = MIGRATION_ARCHITECTURES.find((value) => value === target);
  if (!architecture) return NextResponse.json({ error: "Choose amd64 or arm64" }, { status: 400 });
  try {
    return NextResponse.json({ data: await getMigrationReadiness(architecture) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not read migration inventory" }, { status: 500 });
  }
}
