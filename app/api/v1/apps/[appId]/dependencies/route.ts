import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { findInstalledStackByAppId } from "@/lib/server/modules/apps/stacks-repository";
import { getAppDependencies } from "@/lib/server/modules/apps/dependencies";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ appId: string }> }) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  const { appId } = await context.params;
  try {
    const stack = await findInstalledStackByAppId(appId);
    if (!stack || stack.status !== "installed") return NextResponse.json({ error: "Installed app not found" }, { status: 404 });
    return NextResponse.json({ data: await getAppDependencies(stack) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not read installed app dependencies" }, { status: 500 });
  }
}
