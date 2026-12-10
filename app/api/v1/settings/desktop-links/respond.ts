import { NextResponse } from "next/server";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { DesktopLinkError } from "@/lib/server/modules/desktop-links/service";

/** Run a desktop-links action and turn its outcome into the API's { data } / { error } shape. */
export async function respond<T>(action: string, run: () => Promise<T>, status = 200) {
  try {
    return NextResponse.json({ data: await run() }, { status });
  } catch (error) {
    if (error instanceof DesktopLinkError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    logServerAction({
      level: "error",
      layer: "api",
      action,
      status: "error",
      requestId: createRequestId(),
      message: "Desktop link request failed",
      error,
    });
    return NextResponse.json({ error: "The link could not be saved. Try again." }, { status: 500 });
  }
}
