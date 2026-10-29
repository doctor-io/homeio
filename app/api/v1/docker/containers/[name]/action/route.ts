import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import {
  ContainerActionError,
  controlUnmanagedContainer,
} from "@/lib/server/modules/docker/unmanaged-containers";
import { requireApiSession } from "@/lib/server/modules/auth/api";

export const runtime = "nodejs";

const actionSchema = z.object({
  action: z.enum(["start", "stop", "restart"]),
});

type Context = {
  params: Promise<{
    name: string;
  }>;
};

/**
 * POST /api/v1/docker/containers/:name/action
 *
 * Start, stop or restart a container Homeio did not deploy.
 * Body: { action: "start" | "stop" | "restart" }. Response: 204.
 */
export async function POST(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  const { name } = await context.params;
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Unknown action", code: "invalid_action" },
      { status: 400 },
    );
  }

  try {
    return await withServerTiming(
      {
        layer: "api",
        action: "docker.containers.action.post",
        requestId,
        meta: { containerName: name, containerAction: parsed.data.action },
      },
      async () => {
        await controlUnmanagedContainer(name, parsed.data.action);
        return new NextResponse(null, { status: 204 });
      },
    );
  } catch (error) {
    if (error instanceof ContainerActionError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode },
      );
    }

    logServerAction({
      level: "error",
      layer: "api",
      action: "docker.containers.action.post.response",
      status: "error",
      requestId,
      message: "Failed to control Docker container",
      error,
      meta: { containerName: name, containerAction: parsed.data.action },
    });

    return NextResponse.json(
      { error: "Failed to control Docker container", code: "internal_error" },
      { status: 500 },
    );
  }
}
