import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import { startAppLifecycleAction } from "@/lib/server/modules/store/service";
import { requireApiSession, requireElevatedSession } from "@/lib/server/modules/auth/api";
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
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  const { appId } = await context.params;

  try {
    return await withServerTiming(
      {
        layer: "api",
        action: "store.apps.uninstall.post",
        requestId,
        meta: {
          appId,
        },
      },
      async () => {
        const parsed = uninstallSchema.safeParse(await request.json());
        if (!parsed.success) {
          return NextResponse.json(
            {
              error: "Invalid uninstall payload",
              issues: parsed.error.flatten(),
            },
            { status: 400 },
          );
        }

        // Deleting the app's data cannot be undone: ask for the password again, like a restore.
        if (parsed.data.removeVolumes) {
          const elevated = await requireElevatedSession(request);
          if (elevated.response) return elevated.response;
        }

        const result = await startAppLifecycleAction({
          appId,
          action: "uninstall",
          removeVolumes: parsed.data.removeVolumes,
        });

        return NextResponse.json(result, { status: 202 });
      },
    );
  } catch (error) {
    if (error instanceof StoreOperationError) {
      return NextResponse.json(
        {
          error: error.message,
          code: error.code,
        },
        { status: error.statusCode },
      );
    }

    logServerAction({
      level: "error",
      layer: "api",
      action: "store.apps.uninstall.post.response",
      status: "error",
      requestId,
      message: "Unable to start uninstall operation",
      error,
      meta: {
        appId,
      },
    });

    return NextResponse.json(
      {
        error: "Unable to start uninstall operation",
      },
      { status: 500 },
    );
  }
}
