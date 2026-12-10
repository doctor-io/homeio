import { NextResponse } from "next/server";
import { z } from "zod";
import { handleApiAction } from "@/lib/server/http/api-route";
import { startAppLifecycleAction } from "@/lib/server/modules/store/service";
import { StoreOperationError } from "@/lib/server/modules/apps/operations";

export const runtime = "nodejs";

const installSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  env: z.record(z.string(), z.string()).optional(),
  webUiPort: z.number().int().min(1).max(65535).optional(),
  composeSource: z.string().trim().min(1).max(500_000).optional(),
  resetToCatalog: z.boolean().optional(),
});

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
      action: "store.apps.install.post",
      failure: "Unable to start install operation",
      meta: { appId },
      knownErrors: [StoreOperationError],
    },
    async () => {
      const parsed = installSchema.safeParse(await request.json());
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid install payload", issues: parsed.error.flatten() },
          { status: 400 },
        );
      }

      const result = await startAppLifecycleAction({ appId, action: "install", ...parsed.data });
      return NextResponse.json(result, { status: 202 });
    },
  );
}
