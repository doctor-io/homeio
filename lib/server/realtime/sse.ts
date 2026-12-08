import "server-only";

export function toSseChunk(
  event: string,
  payload: unknown,
  options?: { id?: string },
): string {
  const lines = [options?.id ? `id: ${options.id}` : null].filter(
    (line): line is string => Boolean(line),
  );

  lines.push(`event: ${event}`);
  lines.push(`data: ${JSON.stringify(payload)}`);

  return `${lines.join("\n")}\n\n`;
}

export const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
} as const;

export type SseSend = (event: string, payload: unknown, options?: { id?: string }) => void;

/**
 * A server-sent events response. `subscribe` wires its sources to `send` and
 * returns their teardown; the heartbeat, and closing everything once the client
 * goes away, are handled here. `send` is a no-op after the close.
 */
export function sseResponse(
  signal: AbortSignal,
  subscribe: (send: SseSend) => () => void,
  heartbeatMs = 30_000,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send: SseSend = (event, payload, options) => {
        if (!closed) controller.enqueue(encoder.encode(toSseChunk(event, payload, options)));
      };

      const unsubscribe = subscribe(send);
      const heartbeat = setInterval(() => send("heartbeat", { timestamp: new Date().toISOString() }), heartbeatMs);

      signal.addEventListener("abort", () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        controller.close();
      });
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}
