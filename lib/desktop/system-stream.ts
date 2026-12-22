type StreamHandlers = Record<string, (event: MessageEvent) => void>;

type Subscriber = {
  handlers: StreamHandlers;
  /** The stream is open again after a gap: anything sent meanwhile was missed. */
  onResume?: (gap: { wasHidden: boolean }) => void;
};

// The browser only retries on its own after a dropped connection. An error
// response (a 502 from nginx, a 530 from Cloudflare while Homeio is down)
// closes the stream for good, so reopen it ourselves.
const REOPEN_CLOSED_STREAM_MS = 3_000;

const subscribers = new Set<Subscriber>();
let source: EventSource | null = null;
let reopenTimer: ReturnType<typeof setTimeout> | null = null;
let openedBefore = false;
let wasHidden = false;

function attach(target: EventSource, { handlers }: Subscriber) {
  for (const [type, handler] of Object.entries(handlers)) target.addEventListener(type, handler);
}

function detach(target: EventSource, { handlers }: Subscriber) {
  for (const [type, handler] of Object.entries(handlers)) target.removeEventListener(type, handler);
}

function close() {
  if (reopenTimer) clearTimeout(reopenTimer);
  reopenTimer = null;
  source?.close();
  source = null;
}

function open() {
  close();
  const opened = new EventSource("/api/v1/system/stream");
  source = opened;
  opened.addEventListener("open", () => {
    const gap = { wasHidden };
    wasHidden = false;
    // A tab opened in the background read its data long before this first open.
    if (openedBefore || gap.wasHidden) for (const { onResume } of subscribers) onResume?.(gap);
    openedBefore = true;
  });
  opened.addEventListener("error", () => {
    if (opened.readyState === EventSource.CLOSED) reopenTimer ??= setTimeout(open, REOPEN_CLOSED_STREAM_MS);
  });
  for (const subscriber of subscribers) attach(opened, subscriber);
}

function onVisibilityChange() {
  if (document.visibilityState === "hidden") {
    wasHidden = true;
    close();
  } else if (!source) {
    open();
  }
}

/**
 * Listens to the server's one live stream: metrics, power actions, network and
 * notifications. Every subscriber of a tab shares a single connection, closed
 * while the tab is hidden: plain HTTP/1.1 allows six connections per host for
 * the whole browser, and two tabs holding three each left none for the API.
 */
export function subscribeToSystemStream(handlers: StreamHandlers, onResume?: Subscriber["onResume"]) {
  const subscriber: Subscriber = { handlers, onResume };
  subscribers.add(subscriber);
  if (source) {
    attach(source, subscriber);
  } else if (subscribers.size === 1) {
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (document.visibilityState === "hidden") wasHidden = true;
    else open();
  }

  return () => {
    subscribers.delete(subscriber);
    if (source) detach(source, subscriber);
    if (subscribers.size > 0) return;
    document.removeEventListener("visibilitychange", onVisibilityChange);
    close();
  };
}
