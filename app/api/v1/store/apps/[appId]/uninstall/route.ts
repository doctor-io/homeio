import { NextResponse } from "next/server";
import { z } from "zod";
import { handleApiAction } from "@/lib/server/http/api-route";
import { startAppLifecycleAction } from "@/lib/server/modules/store/service";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { StoreOperationError } from "@/lib/server/modules/apps/operations";

export const runtime = "nodejs";

const uninstallSchema = z.object({
  removeVolumes: z.boolean().optional(),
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
      action: "store.apps.uninstall.post",
      failure: "Unable to start uninstall operation",
      meta: { appId },
      knownErrors: [StoreOperationError],
    },
    async () => {
      const parsed = uninstallSchema.safeParse(await request.json());
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid uninstall payload", issues: parsed.error.flatten() },
          { status: 400 },
        );
      }

      // Deleting the app's data cannot be undone: ask for the password again, like a restore.
      if (parsed.data.removeVolumes) {
        const elevated = await requireElevatedSession(request);
        if (elevated.response) return elevated.response;
      }

      const result = await startAppLifecycleAction({ appId, action: "uninstall", ...parsed.data });
      return NextResponse.json(result, { status: 202 });
    },
  );
}
