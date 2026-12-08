import { handleApiAction } from "@/lib/server/http/api-route";
import { serverEnv } from "@/lib/server/env";
import {
  getLatestNetworkEvent,
  subscribeToNetworkEvents,
} from "@/lib/server/modules/network/events";
import { toSseChunk } from "@/lib/server/realtime/sse";
import type { NetworkEvent } from "@/lib/shared/contracts/network";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return handleApiAction(
    request,
    {
      action: "network.events.stream.get",
      failure: "Unable to stream network events",
      failureCode: "internal_error",
    },
    async () => {
      const encoder = new TextEncoder();

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let closed = false;
          let unsubscribe: (() => void) | null = null;

          const close = () => {
            if (closed) return;
            closed = true;
            if (unsubscribe) unsubscribe();
            controller.close();
          };

          const sendHeartbeat = () => {
            if (closed) return;
            controller.enqueue(
              encoder.encode(
                toSseChunk("heartbeat", {
                  timestamp: new Date().toISOString(),
                }),
              ),
            );
          };

          const sendEvent = (event: NetworkEvent) => {
            if (closed) return;
            controller.enqueue(
              encoder.encode(toSseChunk(event.type, event, { id: event.timestamp })),
            );
          };

          const latest = getLatestNetworkEvent();
          if (latest) {
            sendEvent(latest);
          }

          unsubscribe = subscribeToNetworkEvents(sendEvent);

          const heartbeat = setInterval(sendHeartbeat, serverEnv.SSE_HEARTBEAT_MS);
          const teardown = () => {
            clearInterval(heartbeat);
            close();
          };

          request.signal.addEventListener("abort", teardown);
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    },
  );
}
