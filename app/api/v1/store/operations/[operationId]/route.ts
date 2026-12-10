import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { getStoreOperation } from "@/lib/server/modules/apps/operations";

export const runtime = "nodejs";

type Context = {
  params: Promise<{
    operationId: string;
  }>;
};

export async function GET(request: Request, context: Context) {
  const { operationId } = await context.params;

  return handleApiAction(
    request,
    {
      action: "store.operations.get",
      level: "debug",
      failure: "Unable to fetch operation status",
      meta: {
      operationId,
    },
    },
    async () => {
      const operation = await getStoreOperation(operationId);
      if (!operation) {
        return NextResponse.json(
          {
            error: "Operation not found",
          },
          { status: 404 },
        );
      }

      return NextResponse.json(
        {
          data: operation,
        },
        {
          headers: {
            "Cache-Control": "no-store",
          },
        },
      );
    },
  );
}
