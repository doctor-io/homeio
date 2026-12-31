import "server-only";

import { NextResponse } from "next/server";
import { logServerAction } from "@/lib/server/logging/logger";
import { plainHaError } from "@/lib/server/modules/ha/plain-error";

/**
 * The one failure answer for backup-computer (HA) routes: the exact plain
 * reason and next step from `plainHaError`, never a generic "HA operation
 * failed". The UI toast shows `error` exactly as sent here. Field errors
 * ride along so the UI can flag the exact input. The raw error is logged
 * server-side only.
 */
export function haRouteError(
  error: unknown,
  options: {
    action: string;
    /** Sentence-start operation name, e.g. "Copying the latest data". */
    operation: string;
    requestId: string;
    headers?: Record<string, string>;
  },
): NextResponse {
  const plain = plainHaError(error, options.operation);
  logServerAction({
    level: plain.status >= 500 ? "error" : "warn",
    layer: "api",
    action: options.action,
    status: "error",
    requestId: options.requestId,
    message: plain.message,
    meta: { code: plain.code, ...(plain.reason ? { reason: plain.reason } : {}) },
    // Known plain errors need no stack; unexpected ones keep it in logs.
    error: plain.status >= 500 ? error : undefined,
  });
  return NextResponse.json(
    {
      error: plain.message,
      code: plain.code,
      ...(plain.reason ? { reason: plain.reason } : {}),
      ...(plain.fields?.length ? { fields: plain.fields } : {}),
      operation: options.action,
    },
    { status: plain.status, headers: options.headers },
  );
}
