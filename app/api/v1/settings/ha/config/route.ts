import { NextResponse } from "next/server";
import { requireApiSession, requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import { buildAndSaveHaConfig, getHaConfig, getHaSetupDefaults, haListenerStatusAfterConfigSave, saveHaConfig } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/** Saved backup-computer setup on this computer. Read: session. Write: elevated. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    return NextResponse.json({ data: { config: await getHaConfig(), defaults: await getHaSetupDefaults() } });
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.config.get",
      operation: "Reading the saved backup-computer setup", requestId,
    });
  }
}

export async function PUT(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = await request.json().catch(() => null);
    const config = await saveHaConfig(body);
    return NextResponse.json({ data: { ...config, ...haListenerStatusAfterConfigSave() } });
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.config.save",
      operation: "Saving the backup-computer setup", requestId,
    });
  }
}

/** Simple form: Homeio works out the expert values itself. Elevated. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = await request.json().catch(() => null);
    const config = await buildAndSaveHaConfig(body as never);
    return NextResponse.json({ data: { ...config, ...haListenerStatusAfterConfigSave() } });
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.config.build",
      operation: "Saving the backup-computer setup", requestId,
    });
  }
}
