import { sseResponse } from "@/lib/server/realtime/sse";
import { subscribeToNotifications } from "@/lib/server/modules/notifications/emitter";
import { requireApiSession } from "@/lib/server/modules/auth/api";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  return sseResponse(request.signal, (send) => subscribeToNotifications((event) => send(event.type, event)));
}
