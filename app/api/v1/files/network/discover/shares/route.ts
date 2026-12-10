import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { z } from "zod";
import {
  discoverShares,
  NetworkStorageError,
  startNetworkStorageWatcher,
} from "@/lib/server/modules/files/network-storage";

export const runtime = "nodejs";

const discoverSharesSchema = z.object({
  host: z.string().trim().min(1),
  username: z.string().trim().min(1),
  password: z.string().min(1),
});

startNetworkStorageWatcher();

export async function POST(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.network.discover.shares.post",
      failure: "Unable to discover SMB shares",
      failureCode: "internal_error",
      knownErrors: [NetworkStorageError],
    },
    async () => {
      const payload = await request.json();
      const parsed = discoverSharesSchema.safeParse(payload);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: "Invalid share discovery payload",
            code: "invalid_path",
          },
          {
            status: 400,
          },
        );
      }

      const data = await discoverShares(parsed.data);

      return NextResponse.json(
        {
          data,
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
