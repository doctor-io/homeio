import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { startAppLifecycleAction } from "@/lib/server/modules/store/service";
import { StoreOperationError } from "@/lib/server/modules/apps/operations";

export const runtime = "nodejs";

type Context = {
  params: Promise<{
    appId: string;
  }>;
};

export async function POST(request: Request, context: Context) {
  const { appId } = await context.params;

  return handleApiAction(
    request,
    {
      action: "apps.checkUpdates.post",
      failure: "Unable to check updates for app",
      failureCode: "internal_error",
      meta: { appId },
      knownErrors: [StoreOperationError],
    },
    async () => {
      const result = await startAppLifecycleAction({ appId, action: "check-updates" });
      return NextResponse.json({ operationId: result.operationId, status: "queued", appId }, { status: 202 });
    },
  );
}
