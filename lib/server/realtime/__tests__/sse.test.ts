import { describe, expect, it, vi } from "vitest";
import { SSE_HEADERS, sseResponse, toSseChunk } from "@/lib/server/realtime/sse";

describe("toSseChunk", () => {
  it("formats SSE payload with event and data", () => {
    const chunk = toSseChunk("metrics.updated", { value: 1 });

    expect(chunk).toContain("event: metrics.updated");
    expect(chunk).toContain('data: {"value":1}');
    expect(chunk.endsWith("\n\n")).toBe(true);
  });

  it("includes optional id", () => {
    const chunk = toSseChunk("heartbeat", { ok: true }, { id: "abc" });

    expect(chunk).toContain("id: abc");
  });
});

describe("sseResponse", () => {
  it("streams what the source sends, beats, and unsubscribes once the client leaves", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const unsubscribe = vi.fn();
    const response = sseResponse(
      abort.signal,
      (send) => {
        send("usb.added", { id: 1 });
        return unsubscribe;
      },
      1_000,
    );
    expect(response.headers.get("Content-Type")).toBe(SSE_HEADERS["Content-Type"]);

    const reader = response.body!.getReader();
    const decode = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await decode()).toContain("event: usb.added");

    vi.advanceTimersByTime(1_000);
    expect(await decode()).toContain("event: heartbeat");

    abort.abort();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect((await reader.read()).done).toBe(true);
    vi.useRealTimers();
  });
});
