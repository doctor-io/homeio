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
      action: "store.apps.update.post",
      failure: "Unable to start update operation",
      meta: { appId },
      knownErrors: [StoreOperationError],
    },
    async () => {
      const result = await startAppLifecycleAction({ appId, action: "update" });
      return NextResponse.json(result, { status: 202 });
    },
  );
}
