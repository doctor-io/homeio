import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireApiSession: vi.fn(),
  logServerAction: vi.fn(),
}));

vi.mock("@/lib/server/modules/auth/api", () => ({ requireApiSession: mocks.requireApiSession }));
vi.mock("@/lib/server/logging/logger", () => ({
  createRequestId: () => "req-1",
  logServerAction: mocks.logServerAction,
  withServerTiming: (_options: unknown, fn: () => Promise<unknown>) => fn(),
}));

import { handleApiAction } from "@/lib/server/http/api-route";

class KnownError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

const request = new Request("http://localhost/api/x", { method: "POST" });
const options = { action: "x.post", failure: "Unable to do x", knownErrors: [KnownError] };

describe("handleApiAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireApiSession.mockResolvedValue({ session: { userId: "u1" }, response: null });
  });

  it("answers with the session's refusal without running the action", async () => {
    const refusal = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    mocks.requireApiSession.mockResolvedValueOnce({ session: null, response: refusal });
    const run = vi.fn();

    expect(await handleApiAction(request, options, run)).toBe(refusal);
    expect(run).not.toHaveBeenCalled();
  });

  it("returns the action's response and passes it the session", async () => {
    const response = await handleApiAction(request, options, async ({ session, requestId }) =>
      NextResponse.json({ session, requestId }),
    );

    expect(await response.json()).toEqual({ session: { userId: "u1" }, requestId: "req-1" });
  });

  it("answers a known error with its own message, code and status", async () => {
    const response = await handleApiAction(request, options, async () => {
      throw new KnownError("Port in use", "port_in_use", 409);
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Port in use", code: "port_in_use" });
    expect(mocks.logServerAction).not.toHaveBeenCalled();
  });

  it("logs an unexpected error and hides it behind a generic 500", async () => {
    const response = await handleApiAction(
      request,
      { ...options, failureCode: "internal_error" },
      async () => {
        throw new Error("secret internals");
      },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Unable to do x", code: "internal_error" });
    expect(mocks.logServerAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "x.post.response", requestId: "req-1" }),
    );
  });
});
