import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { findInstalledStackByAppId } from "@/lib/server/modules/apps/stacks-repository";
import { readPreviousCompose } from "@/lib/server/modules/apps/compose-history";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ appId: string }> }) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  const { appId } = await context.params;
  const stack = await findInstalledStackByAppId(appId);
  const compose = stack && stack.status !== "not_installed" ? await readPreviousCompose(stack.composePath) : null;
  if (compose === null) {
    return NextResponse.json({ error: "No previous Compose revision is available" }, { status: 404 });
  }
  return new NextResponse(compose, {
    headers: {
      "Content-Type": "application/yaml; charset=utf-8",
      "Content-Disposition": 'attachment; filename="previous-compose.yml"',
      "Cache-Control": "no-store",
    },
  });
}
