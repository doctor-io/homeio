import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { createDiagnosticReport } from "@/lib/server/modules/system/diagnostics";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await requireApiSession(request);
  if (session.response) return session.response;
  try {
    const report = await createDiagnosticReport();
    return new NextResponse(JSON.stringify(report, null, 2) + "\n", {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="homeio-diagnostics.json"',
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json({ error: "Could not prepare the diagnostic report." }, { status: 500 });
  }
}
