import { type NextRequest, NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { z } from "zod";
import { FileHistoryError } from "@/lib/server/modules/files/file-history-policy";
import { serverEnv } from "@/lib/server/env";
import {
  FileServiceError,
  readFileForViewer,
  writeTextFile,
} from "@/lib/server/modules/files/service";

export const runtime = "nodejs";

const writeSchema = z.object({
  path: z.string().trim().min(1),
  content: z.string(),
  expectedMtimeMs: z.number().finite().optional(),
});

export async function GET(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "files.content.get",
      failure: "Unable to read file",
      failureCode: "internal_error",
      knownErrors: [FileServiceError],
    },
    async () => {
      const filePath = request.nextUrl.searchParams.get("path");
      if (!filePath) {
        return NextResponse.json(
          {
            error: "Missing file path",
            code: "invalid_path",
          },
          { status: 400 },
        );
      }

      const data = await readFileForViewer({
        path: filePath,
        includeHidden: serverEnv.FILES_ALLOW_HIDDEN,
      });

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

export async function PUT(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.content.put",
      failure: "Unable to save file",
      failureCode: "internal_error",
      knownErrors: [FileServiceError, FileHistoryError],
    },
    async ({ session }) => {
      const payload = await request.json();
      const parsed = writeSchema.safeParse(payload);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: "Invalid write payload",
            code: "invalid_path",
          },
          { status: 400 },
        );
      }

      const data = await writeTextFile({
        ...parsed.data,
        historyUserId: session.userId,
        includeHidden: serverEnv.FILES_ALLOW_HIDDEN,
      });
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
