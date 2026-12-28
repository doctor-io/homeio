import { NextResponse } from "next/server";
import { z } from "zod";
import { serverEnv } from "@/lib/server/env";
import { handleApiAction } from "@/lib/server/http/api-route";
import { storageAnalysisJobs } from "@/lib/server/modules/system/storage-analysis";
import { StorageAnalysisError } from "@/lib/server/modules/system/storage-analysis-scan";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };
const options = (method: string) => ({
  action: `system.storage-analysis.${method}`,
  level: "debug" as const,
  failure: "Unable to analyze storage.",
  knownErrors: [StorageAnalysisError],
});

function assertAvailable() {
  if (serverEnv.DEMO_MODE) throw new StorageAnalysisError("Storage analysis is unavailable in demo mode.", 403, "demo");
}

export async function GET(request: Request) {
  return handleApiAction(request, options("get"), async ({ session }) => {
    assertAvailable();
    return NextResponse.json({ data: storageAnalysisJobs.get(session.sessionId) }, { headers: noStore });
  });
}

export async function POST(request: Request) {
  return handleApiAction(request, options("post"), async ({ session }) => {
    assertAvailable();
    const input = z.object({ path: z.array(z.string().max(255)).max(32) }).strict()
      .safeParse(await request.json().catch(() => null));
    if (!input.success) throw new StorageAnalysisError("Invalid folder.", 400, "invalid_folder");
    return NextResponse.json({ data: storageAnalysisJobs.start(session.sessionId, input.data.path) }, { status: 202, headers: noStore });
  });
}

export async function DELETE(request: Request) {
  return handleApiAction(request, options("delete"), async ({ session }) => {
    assertAvailable();
    const id = z.string().uuid().safeParse(new URL(request.url).searchParams.get("id"));
    if (!id.success) throw new StorageAnalysisError("Invalid scan.", 400, "invalid_scan");
    return NextResponse.json({ data: storageAnalysisJobs.cancel(session.sessionId, id.data) }, { headers: noStore });
  });
}
