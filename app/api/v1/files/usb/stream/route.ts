import { sseResponse } from "@/lib/server/realtime/sse";
import { subscribeToUsbEvents } from "@/lib/server/modules/files/usb-emitter";
import { requireApiSession } from "@/lib/server/modules/auth/api";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  return sseResponse(request.signal, (send) => subscribeToUsbEvents((event) => send(event.type, event)));
}
