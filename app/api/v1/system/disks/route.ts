import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import type { NextRequest } from "next/server";
import { logServerAction } from "@/lib/server/logging/logger";
import { getDiskInventory } from "@/lib/server/modules/system/disk-service";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "system.disks.list",
      failure: "Failed to list disks",
    },
    async ({ requestId }) => {
      const inventory = await getDiskInventory();

      logServerAction({
        layer: "api",
        action: "system.disks.list.response",
        status: inventory.unavailableReason ? "error" : "success",
        requestId,
        message: inventory.unavailableReason ?? `Listed ${inventory.disks.length} disk(s)`,
      });

      return NextResponse.json({ data: inventory });
    },
  );
}
