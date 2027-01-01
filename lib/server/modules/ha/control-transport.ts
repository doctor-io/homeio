import "server-only";

import { randomUUID } from "node:crypto";
import { Agent, createServer, request } from "node:https";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import { z } from "zod";
import {
  parsePeerBody, peerStatusFor, peerStatusQuerySchema, readOperationalContext,
  recipientOfferFor, RECIPIENT_OFFER_PATH,
  type OperationalStatusContext, type RecipientAdmission,
} from "./operational-status";
import { authenticatedPeer, peerClientOptions, peerServerOptions } from "./peer-tls";
import {
  assertLocalPrivateEndpoint, parsePrivateEndpoint, type PrivateEndpoint,
} from "./private-endpoint";
import { ClusterStateError, parseClusterState } from "./state";
import { parseEnrollmentMarker } from "./enrollment-marker";
import { verifyOutgoingHandoffGrant } from "./handoff";

/**
 * Authenticated HA control plane over the same pinned mTLS trust as status /
 * dataset transport. Only explicit message kinds, bounded bodies, no generic
 * RPC, no shell/files, no automatic retry: a lost response is an unknown
 * outcome the coordinator must reconcile from durable journals, never by
 * blindly resending a handoff grant.
 */
export const CONTROL_PATH = "/ha/v1/control";
const MAX_BODY = 256 * 1024;
const DEADLINE_MS = 30_000;

const messageSchema = z.strictObject({
  version: z.literal(1),
  messageId: z.uuid(),
  kind: z.enum([
    "recipient-offer",        // scoped encrypted database recipient key
    "checkpoint-offer",      // receipt + dataset offers -> target commits
    "handoff-grant",         // signed grant -> target promotes, returns ack
    "admission-receipt",     // signed receipt -> standby accepts, returns ack
    "checkpoint-status",     // target reports committed digest / journal state
    "copy-request",          // backup asks main to copy now (main still owns the copy)
    "replication-interval",  // paired computers keep the same copy interval
  ]),
  clusterId: z.uuid(),
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  fromNodeId: z.uuid(),
  targetNodeId: z.uuid(),
  payload: z.unknown(),
});
export type HaControlMessage = z.infer<typeof messageSchema>;
export type HaControlHandler = (
  message: HaControlMessage, peerNodeId: string, signal: AbortSignal,
) => Promise<unknown>;

function conflict(reason?: string, detail?: string): never {
  throw new ClusterStateError("conflict", reason, detail);
}

/** Sub-reason codes are safe to send back to the authenticated peer so
 * the operator sees the exact failure on the computer they are using,
 * not a bare "conflict" whose cause only exists in the peer's log.
 * Only the code (+ short safe detail) crosses; never raw error text. */
const SAFE_REASON = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$/;
function peerFailureBody(error: unknown): string {
  if (error instanceof ClusterStateError && SAFE_REASON.test(error.reason)) {
    const detail = error.detail && error.detail.length <= 200 &&
      !/[\r\n]/.test(error.detail) ? error.detail : undefined;
    return JSON.stringify({
      status: "rejected", code: error.code, reason: error.reason,
      ...(detail ? { detail } : {}),
    });
  }
  const errno = (error as NodeJS.ErrnoException | null)?.code;
  if (errno && SAFE_REASON.test(errno)) {
    return JSON.stringify({ status: "rejected", code: "io", reason: errno });
  }
  return '{"status":"rejected"}';
}

function peerFailureError(body: string, kind: string): ClusterStateError {
  try {
    const parsed = JSON.parse(body) as {
      code?: unknown; reason?: unknown; detail?: unknown;
    };
    if (typeof parsed.reason === "string" && SAFE_REASON.test(parsed.reason)) {
      const detail = typeof parsed.detail === "string" && parsed.detail.length <= 200
        ? parsed.detail : undefined;
      return new ClusterStateError(
        parsed.code === "busy" || parsed.code === "missing" ||
        parsed.code === "unsafe-path" || parsed.code === "invalid"
          ? parsed.code : "conflict",
        parsed.reason,
        detail ? `${detail} (reported by the other computer during ${kind})`
          : `reported by the other computer during ${kind}`,
      );
    }
  } catch { /* fall through to the generic peer rejection */ }
  return new ClusterStateError(
    "conflict", "peer-rejected",
    `the other computer turned away the ${kind} request without a reason code; check its Homeio logs`,
  );
}

/** Unlike normal RPCs, a handoff must originate from a durably quarantined
 * source. Its wire generation is the grant's original standby generation. */
async function outboundContext(options: OperationalStatusContext & {
  kind: HaControlMessage["kind"]; payload: unknown; targetNodeId: string;
}) {
  if (options.kind !== "handoff-grant") {
    const context = await readOperationalContext(options);
    return { ...context, generation: context.state.membership.generation };
  }
  const state = parseClusterState(await options.loadState());
  const marker = parseEnrollmentMarker(await options.loadMarker());
  if (!state.membership || state.nodeId !== options.local.nodeId ||
      marker.nodeId !== state.nodeId || marker.clusterId !== state.membership.clusterId ||
      marker.generation !== state.membership.generation || marker.revision !== state.revision) conflict();
  const trust = await options.pairing.activeTrust(state, "handoff");
  const grant = verifyOutgoingHandoffGrant({ grant: options.payload, state, local: options.local, trust });
  if (grant.payload.targetNodeId !== options.targetNodeId ||
      JSON.stringify(state) !== JSON.stringify(await options.loadState()) ||
      JSON.stringify(marker) !== JSON.stringify(await options.loadMarker())) conflict();
  return { state: { ...state, membership: state.membership }, trust, generation: grant.payload.sourceGeneration };
}

async function parseBody(req: IncomingMessage): Promise<unknown> {
  const length = req.headers["content-length"];
  if (req.headers["content-type"] !== "application/json" || req.headers["transfer-encoding"] ||
      typeof length !== "string" || !/^[1-9][0-9]{0,6}$/.test(length) ||
      Number(length) > MAX_BODY) conflict();
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += data.length;
    if (bytes > Number(length) || bytes > MAX_BODY) conflict();
    chunks.push(data);
  }
  if (bytes !== Number(length)) conflict();
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes)));
  } catch { return conflict(); }
}

export async function startHaControlListener(options: OperationalStatusContext & {
  endpoint: PrivateEndpoint;
  handler: HaControlHandler;
  /** Also serve peer-status + recipient-offer on this same private port, so
   * capture/ownership probes work without a second listener. */
  recipientAdmission?: RecipientAdmission;
  /** Long checkpoint offers need hours; default stays 30s. Bounded 12h. */
  handlerDeadlineMs?: number;
}): Promise<{ close: () => Promise<void>; refreshTrust: () => Promise<void> }> {
  const endpoint = assertLocalPrivateEndpoint(options.endpoint);
  const handlerDeadlineMs = options.handlerDeadlineMs ?? DEADLINE_MS;
  if (!Number.isInteger(handlerDeadlineMs) || handlerDeadlineMs < DEADLINE_MS ||
      handlerDeadlineMs > 12 * 60 * 60_000) conflict();
  const initial = await readOperationalContext(options);
  const sockets = new Set<Duplex>();
  let closing: Promise<void> | undefined;
  const server = createServer({
    ...peerServerOptions(options.local, initial.trust),
    handshakeTimeout: 3000, maxHeaderSize: 4096, headersTimeout: 3000,
    requestTimeout: handlerDeadlineMs, connectionsCheckingInterval: 1000, keepAliveTimeout: 1000,
  }, async (req, res) => {
    const respond = (code: number, body: string) => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(code, {
        "Content-Type": "application/json", "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(body), Connection: "close",
      });
      res.end(body);
    };
    if (req.method !== "POST" ||
        (req.url !== CONTROL_PATH && req.url !== "/ha/v1/status" &&
         !(req.url === RECIPIENT_OFFER_PATH && options.recipientAdmission))) {
      respond(404, '{"status":"rejected"}');
      return;
    }
    try {
      if (req.url === "/ha/v1/status") {
        const query = peerStatusQuerySchema.parse(await parsePeerBody(req));
        const status = peerStatusFor(query, await readOperationalContext(options),
          req.socket as TLSSocket);
        respond(200, JSON.stringify(status));
        return;
      }
      if (req.url === RECIPIENT_OFFER_PATH && options.recipientAdmission) {
        respond(200, JSON.stringify(
          await recipientOfferFor(options, options.recipientAdmission, req)));
        return;
      }
      const message = messageSchema.parse(await parseBody(req));
      const context = await readOperationalContext(options);
      const peer = authenticatedPeer(req.socket as TLSSocket, context.trust);
      const { state } = context;
      const generationOk = message.kind === "handoff-grant" ||
          message.kind === "checkpoint-status"
        ? message.generation === state.membership.generation ||
          message.generation === state.membership.generation + 1
        : message.generation === state.membership.generation;
      if (message.fromNodeId !== peer.nodeId || message.targetNodeId !== state.nodeId ||
          message.clusterId !== state.membership.clusterId || !generationOk ||
          !state.membership.members.includes(peer.nodeId)) {
        conflict("control-peer-mismatch",
          `kind=${message.kind} generation=${message.generation} thisGeneration=${state.membership.generation}`);
      }
      if (message.kind === "handoff-grant" && (state.role !== "standby" ||
          state.operation || state.membership.primaryNodeId !== peer.nodeId)) conflict();
      const result = await options.handler(
        message, peer.nodeId, AbortSignal.timeout(handlerDeadlineMs),
      );
      // Trust/scope must still hold after handling before acknowledging.
      const fresh = await readOperationalContext(options);
      authenticatedPeer(req.socket as TLSSocket, fresh.trust);
      const body = JSON.stringify({ messageId: message.messageId, result });
      if (Buffer.byteLength(body) > MAX_BODY) conflict();
      respond(200, body);
    } catch (error) {
      const reason = error instanceof ClusterStateError
        ? error.reason
        : (error as NodeJS.ErrnoException | null)?.code ?? "unknown";
      console.error(
        `[backup computer] control request from ${req.socket.remoteAddress ?? "unknown address"} ` +
        `rejected [reason: ${reason}]:`,
        error instanceof Error ? error.stack : "unknown");
      respond(409, peerFailureBody(error));
    }
  });
  server.maxConnections = 4;
  server.maxHeadersCount = 16;
  server.maxRequestsPerSocket = 1;
  server.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  server.on("upgrade", (_req, socket) => socket.destroy());
  server.on("connect", (_req, socket) => socket.destroy());

  function close(): Promise<void> {
    if (!closing) closing = new Promise(resolve => {
      server.close(() => resolve());
      for (const socket of sockets) socket.destroy();
    });
    return closing;
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const failed = () => reject(new ClusterStateError("conflict"));
      server.once("error", failed);
      server.listen(endpoint.port, endpoint.host, () => {
        server.removeListener("error", failed);
        resolve();
      });
    });
    server.on("error", () => { void close(); });
    return { close, refreshTrust: async () => {
      if (closing) conflict();
      try {
        const context = await readOperationalContext(options);
        server.setSecureContext(peerServerOptions(options.local, context.trust));
        for (const socket of sockets) socket.destroy();
      } catch { await close(); conflict(); }
    } };
  } catch { await close(); return conflict(); }
}

/** Send one control message; resolve with the handler result. Any transport
 * failure is an unknown outcome — callers reconcile, never auto-retry. */
export async function sendHaControlMessage(options: OperationalStatusContext & {
  endpoint: PrivateEndpoint;
  targetNodeId: string;
  kind: HaControlMessage["kind"];
  payload: unknown;
  signal: AbortSignal;
  deadlineMs?: number;
}): Promise<unknown> {
  const deadlineMs = options.deadlineMs ?? DEADLINE_MS;
  if (!Number.isInteger(deadlineMs) || deadlineMs < DEADLINE_MS ||
      deadlineMs > 12 * 60 * 60_000) conflict();
  const endpoint = parsePrivateEndpoint(options.endpoint);
  const { state, trust, generation } = await outboundContext(options);
  const peer = trust.find(item => item.nodeId === options.targetNodeId);
  if (!peer || !state.membership.members.includes(peer.nodeId)) {
    conflict("control-peer-untrusted", `kind=${options.kind}`);
  }
  const message: HaControlMessage = {
    version: 1, messageId: randomUUID(), kind: options.kind,
    clusterId: state.membership.clusterId, generation,
    fromNodeId: state.nodeId, targetNodeId: peer.nodeId, payload: options.payload,
  };
  const body = JSON.stringify(message);
  if (Buffer.byteLength(body) > MAX_BODY) conflict();
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(deadlineMs)]);
  const agent = new Agent({ keepAlive: false, maxSockets: 1 });
  try {
    const result = await new Promise<unknown>((resolve, reject) => {
      const req = request({
        ...peerClientOptions(options.local, peer),
        host: endpoint.host, port: endpoint.port, path: CONTROL_PATH,
        method: "POST", agent, signal, maxHeaderSize: 4096,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body), Connection: "close",
        },
      }, res => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", chunk => {
          const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += data.length;
          if (bytes > MAX_BODY) { res.destroy(); reject(new ClusterStateError("conflict")); return; }
          chunks.push(data);
        });
        res.on("error", reject);
        res.on("end", () => {
          if (res.statusCode !== 200) {
            reject(peerFailureError(
              Buffer.concat(chunks, bytes).toString("utf8"), options.kind));
            return;
          }
          try {
            const parsed = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8")) as {
              messageId?: unknown; result?: unknown;
            };
            if (parsed.messageId !== message.messageId) {
              reject(new ClusterStateError("conflict"));
              return;
            }
            resolve(parsed.result);
          } catch { reject(new ClusterStateError("conflict")); }
        });
      });
      req.once("error", reject);
      req.end(body);
    });
    const fresh = await outboundContext(options);
    if (!fresh.trust.some(item => item.nodeId === peer.nodeId && item.pin === peer.pin)) {
      conflict("control-peer-untrusted", `kind=${options.kind} trust changed during the request`);
    }
    return result;
  } finally { agent.destroy(); }
}
