import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { z } from "zod";
import {
  addShare,
  getShareInfo,
  NetworkStorageError,
  startNetworkStorageWatcher,
} from "@/lib/server/modules/files/network-storage";

export const runtime = "nodejs";

const createNetworkShareSchema = z.object({
  host: z.string().trim().min(1),
  share: z.string().trim().min(1),
  username: z.string().trim().min(1),
  password: z.string().min(1),
});

startNetworkStorageWatcher();

export async function GET(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.network.shares.get",
      level: "debug",
      failure: "Unable to load network shares",
      failureCode: "internal_error",
      knownErrors: [NetworkStorageError],
    },
    async () => {
      const data = await getShareInfo();

      return NextResponse.json(
        {
          data,
          meta: {
            count: data.length,
          },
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

export async function POST(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.network.shares.post",
      failure: "Unable to create network share",
      failureCode: "internal_error",
      knownErrors: [NetworkStorageError],
    },
    async () => {
      const payload = await request.json();
      const parsed = createNetworkShareSchema.safeParse(payload);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: "Invalid network share payload",
            code: "invalid_path",
          },
          {
            status: 400,
          },
        );
      }

      const data = await addShare(parsed.data);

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
