import type { IncomingMessage } from "node:http";

/**
 * Upgrade requests the app gate has claimed. Kept apart from the gate so the
 * terminal's websocket server can check it without loading the gate's
 * database and auth code.
 */
export const gatedRequests = new WeakSet<IncomingMessage>();
