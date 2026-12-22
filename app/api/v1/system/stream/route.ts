import { serverEnv } from "@/lib/server/env";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import { getLatestNetworkEvent, subscribeToNetworkEvents } from "@/lib/server/modules/network/events";
import { subscribeToNotifications } from "@/lib/server/modules/notifications/emitter";
import { subscribeToPowerActions } from "@/lib/server/modules/system/power-action-events";
import { getSystemMetricsSnapshot } from "@/lib/server/modules/system/service";
import { toSseChunk, SSE_HEADERS } from "@/lib/server/realtime/sse";
import { requireApiSession } from "@/lib/server/modules/auth/api";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const encoder = new TextEncoder();
  const requestId = createRequestId();

  return withServerTiming(
    {
      layer: "api",
      action: "system.stream.sse.connect",
      requestId,
    },
    async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let closed = false;
          const connectedAt = performance.now();

          const pushMetrics = async () => {
            if (closed) return;

            try {
              const snapshot = await getSystemMetricsSnapshot();
              if (closed) return;

              controller.enqueue(
                encoder.encode(
                  toSseChunk("metrics.updated", snapshot, {
                    id: snapshot.timestamp,
                  }),
                ),
              );
            } catch (error) {
              logServerAction({
                level: "error",
                layer: "realtime",
                action: "system.stream.sse.metrics",
                status: "error",
                requestId,
                error,
              });
            }
          };

          void pushMetrics();

          const send = (type: string, event: unknown) => {
            if (!closed) controller.enqueue(encoder.encode(toSseChunk(type, event)));
          };
          const latestNetworkEvent = getLatestNetworkEvent();
          if (latestNetworkEvent) send(latestNetworkEvent.type, latestNetworkEvent);
          // Everything the desktop listens to goes through this one connection:
          // over HTTP/1.1 a browser has six per host, all tabs together.
          const unsubscribers = [
            subscribeToPowerActions((event) => send("system.power-action", event)),
            subscribeToNetworkEvents((event) => send(event.type, event)),
            subscribeToNotifications((event) => send(event.type, event)),
          ];

          const metricsInterval = setInterval(
            () => {
              void pushMetrics();
            },
            serverEnv.METRICS_PUBLISH_INTERVAL_MS,
          );

          const heartbeatInterval = setInterval(() => {
            if (closed) return;

            controller.enqueue(
              encoder.encode(
                toSseChunk("heartbeat", { timestamp: new Date().toISOString() }),
              ),
            );
          }, serverEnv.SSE_HEARTBEAT_MS);

          const close = () => {
            if (closed) return;
            closed = true;
            for (const unsubscribe of unsubscribers) unsubscribe();
            clearInterval(metricsInterval);
            clearInterval(heartbeatInterval);
            controller.close();

            logServerAction({
              layer: "realtime",
              action: "system.stream.sse.disconnect",
              status: "success",
              requestId,
              durationMs: Number((performance.now() - connectedAt).toFixed(2)),
            });
          };

          request.signal.addEventListener("abort", close);
        },
      });

      return new Response(stream, {
        headers: SSE_HEADERS,
      });
    },
  );
}
