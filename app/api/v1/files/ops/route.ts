import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { z } from "zod";
import { serverEnv } from "@/lib/server/env";
import {
  createDirectoryEntry,
  createFileEntry,
  FileServiceError,
  getEntryInfo,
  pasteEntry,
  renameEntry,
  toggleStarEntry,
  unzipEntry,
} from "@/lib/server/modules/files/service";

export const runtime = "nodejs";

const opsSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create_folder"),
    parentPath: z.string().trim().default(""),
    name: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("create_file"),
    parentPath: z.string().trim().default(""),
    name: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("paste"),
    sourcePath: z.string().trim().min(1),
    destinationPath: z.string().trim().default(""),
    operation: z.enum(["copy", "move"]),
    collision: z.enum(["replace", "keep-both", "skip"]).optional(),
  }),
  z.object({
    action: z.literal("rename"),
    path: z.string().trim().min(1),
    newName: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("get_info"),
    path: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("toggle_star"),
    path: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("unzip"),
    path: z.string().trim().min(1),
  }),
]);

export async function POST(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.ops.post",
      failure: "Unable to execute file operation",
      failureCode: "internal_error",
      knownErrors: [FileServiceError],
    },
    async () => {
      const payload = await request.json();
      const parsed = opsSchema.safeParse(payload);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: "Invalid files operation payload",
            code: "invalid_path",
          },
          { status: 400 },
        );
      }

      const includeHidden = serverEnv.FILES_ALLOW_HIDDEN;
      if (parsed.data.action === "create_folder") {
        const data = await createDirectoryEntry({
          parentPath: parsed.data.parentPath,
          name: parsed.data.name,
          includeHidden,
        });
        return NextResponse.json(
          { data },
          {
            headers: {
              "Cache-Control": "no-store",
            },
          },
        );
      }

      if (parsed.data.action === "create_file") {
        const data = await createFileEntry({
          parentPath: parsed.data.parentPath,
          name: parsed.data.name,
          includeHidden,
        });
        return NextResponse.json(
          { data },
          {
            headers: {
              "Cache-Control": "no-store",
            },
          },
        );
      }

      if (parsed.data.action === "rename") {
        const data = await renameEntry({
          path: parsed.data.path,
          newName: parsed.data.newName,
          includeHidden,
        });
        return NextResponse.json(
          { data },
          {
            headers: {
              "Cache-Control": "no-store",
            },
          },
        );
      }

      if (parsed.data.action === "get_info") {
        const data = await getEntryInfo({
          path: parsed.data.path,
          includeHidden,
        });
        return NextResponse.json(
          { data },
          {
            headers: {
              "Cache-Control": "no-store",
            },
          },
        );
      }

      if (parsed.data.action === "toggle_star") {
        const data = await toggleStarEntry({
          path: parsed.data.path,
          includeHidden,
        });
        return NextResponse.json(
          { data },
          {
            headers: {
              "Cache-Control": "no-store",
            },
          },
        );
      }

      if (parsed.data.action === "unzip") {
        const data = await unzipEntry({
          path: parsed.data.path,
          includeHidden,
        });
        return NextResponse.json(
          { data },
          {
            headers: {
              "Cache-Control": "no-store",
            },
          },
        );
      }

      const data = await pasteEntry({
        sourcePath: parsed.data.sourcePath,
        destinationPath: parsed.data.destinationPath,
        operation: parsed.data.operation,
        collision: parsed.data.collision,
        includeHidden,
      });
      return NextResponse.json(
        { data },
        {
          headers: {
            "Cache-Control": "no-store",
          },
        },
      );
    },
  );
}
