import "server-only";

import { NextResponse } from "next/server";
import { createRequestId, logServerAction, withServerTiming } from "@/lib/server/logging/logger";
import { requireApiSession, type ApiSession } from "@/lib/server/modules/auth/api";
import type { LogLevel } from "@/lib/shared/contracts/logging";
import { HaActionError } from "@/lib/server/modules/ha/action-error";
import { HaRoleError } from "@/lib/server/modules/ha/runtime";

/** A domain error a route may answer with as-is: its message, code and status reach the client. */
type KnownErrorClass = abstract new (...args: never[]) => Error & { code: string; statusCode: number };

export type ApiActionOptions = {
  /** Log action name, e.g. "apps.stop.post"; failures log as `${action}.response`. */
  action: string;
  /** Level of the start/success timing logs; "debug" keeps busy polling routes quiet. */
  level?: LogLevel;
  /** Message sent with the 500 when an unexpected error escapes. */
  failure: string;
  /** Code sent with that 500, when the route's clients expect one. */
  failureCode?: string;
  meta?: Record<string, unknown>;
  knownErrors?: KnownErrorClass[];
};

type ApiActionContext = { session: ApiSession; requestId: string };

/**
 * The shell every authenticated API action shares: session check, timing log,
 * known domain errors answered with their own status, anything else logged and
 * answered with a generic 500 so internals never leak.
 */
export async function handleApiAction(
  request: Request,
  options: ApiActionOptions,
  run: (context: ApiActionContext) => Promise<Response>,
): Promise<Response> {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();

  try {
    return await withServerTiming(
      { layer: "api", level: options.level, action: options.action, requestId, meta: options.meta },
      () => run({ session: apiSession.session, requestId }),
    );
  } catch (error) {
    // Backup-computer role/setup errors are always safe to show exactly:
    // on the backup computer every app change must say so plainly (and
    // name the main computer), never a generic "unable to start".
    if (error instanceof HaRoleError || error instanceof HaActionError) {
      return NextResponse.json(
        {
          error: error.message,
          code: error instanceof HaRoleError ? error.code : "ha_field_error",
          ...(error instanceof HaActionError && error.fields.length
            ? { fields: error.fields } : {}),
        },
        { status: error.statusCode },
      );
    }
    const known = options.knownErrors?.find((ErrorClass) => error instanceof ErrorClass);
    if (known) {
      const { message, code, statusCode } = error as InstanceType<KnownErrorClass>;
      return NextResponse.json({ error: message, code }, { status: statusCode });
    }

    logServerAction({
      level: "error",
      layer: "api",
      action: `${options.action}.response`,
      status: "error",
      requestId,
      message: options.failure,
      error,
      meta: options.meta,
    });

    return NextResponse.json(
      options.failureCode ? { error: options.failure, code: options.failureCode } : { error: options.failure },
      { status: 500 },
    );
  }
}
