import { handleApiAction } from "@/lib/server/http/api-route";
import { serverEnv } from "@/lib/server/env";
import {
  getLatestNetworkEvent,
  subscribeToNetworkEvents,
} from "@/lib/server/modules/network/events";
import { sseResponse } from "@/lib/server/realtime/sse";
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
      return sseResponse(
        request.signal,
        (send) => {
          const sendEvent = (event: NetworkEvent) => send(event.type, event, { id: event.timestamp });
          const latest = getLatestNetworkEvent();
          if (latest) sendEvent(latest);
          return subscribeToNetworkEvents(sendEvent);
        },
        serverEnv.SSE_HEARTBEAT_MS,
      );
    },
  );
}
