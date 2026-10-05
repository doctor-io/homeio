import { toSseChunk } from "@/lib/server/realtime/sse";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { resolvePathWithinFilesRoot } from "@/lib/server/modules/files/path-resolver";
import { watchDirectory } from "@/lib/server/modules/files/directory-watcher";
import { subscribeToUsbEvents } from "@/lib/server/modules/files/usb-emitter";

export const runtime = "nodejs";

/** A Files window watches its folder and the Trash; a few more is plenty. */
const MAX_PATHS = 8;

/**
 * `GET /api/v1/files/watch/stream?path=Documents&path=Trash`: the one stream
 * a Files window keeps open. It sends `files.changed` with `{ path }` when a
 * watched folder's children change, and the `usb.*` events. Paths are the
 * ones the Files API takes, checked against the files root.
 *
 * One stream, not one per concern: over plain HTTP/1.1 (the LAN address) a
 * browser holds six connections per host, and every open stream takes one.
 */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  const requested = [...new Set(new URL(request.url).searchParams.getAll("path"))].slice(0, MAX_PATHS);
  const targets: { path: string; absolutePath: string }[] = [];
  for (const path of requested) {
    try {
      const resolved = await resolvePathWithinFilesRoot({
        inputPath: path,
        allowEmpty: true,
        allowHiddenSegments: true,
      });
      targets.push({ path, absolutePath: resolved.absolutePath });
    } catch {
      // Outside the root or gone: not watched, and not worth failing the rest.
    }
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (event: string, payload: unknown) => {
        if (!closed) controller.enqueue(encoder.encode(toSseChunk(event, payload)));
      };

      const unsubscribers: (() => void)[] = [];
      const watching: string[] = [];
      for (const target of targets) {
        const unsubscribe = watchDirectory(target.absolutePath, () =>
          send("files.changed", { path: target.path }),
        );
        if (unsubscribe) {
          unsubscribers.push(unsubscribe);
          watching.push(target.path);
        }
      }
      unsubscribers.push(subscribeToUsbEvents((event) => send(event.type, event)));
      send("files.watching", { paths: watching });

      const heartbeat = setInterval(() => {
        send("heartbeat", { timestamp: new Date().toISOString() });
      }, 30_000);

      const close = () => {
        if (closed) return;
        closed = true;
        for (const unsubscribe of unsubscribers) unsubscribe();
        clearInterval(heartbeat);
        controller.close();
      };
      request.signal.addEventListener("abort", close);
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
}
