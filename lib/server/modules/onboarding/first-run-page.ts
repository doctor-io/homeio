import "server-only";

import os from "node:os";
import { serverEnv } from "@/lib/server/env";
import { readAppearanceSettings } from "@/lib/server/modules/settings/appearance-repository";

/**
 * What the first-run pages know before anyone has signed in: the server's
 * name for "Set up …", the version, the saved wallpaper (the signed-out
 * client can't read it), and a true sentence about usage stats.
 */
export async function readFirstRunPageProps() {
  const { wallpaper } = await readAppearanceSettings();
  return {
    hostname: os.hostname().replace(/\.local$/, "") || "homeio",
    version: process.env.NEXT_PUBLIC_APP_VERSION ?? "",
    wallpaper,
    telemetryNote: serverEnv.HOMEIO_TELEMETRY
      ? "Homeio sends anonymous usage stats twice a day. Turn them off in Settings › Advanced."
      : "This server sends no usage stats.",
  };
}
