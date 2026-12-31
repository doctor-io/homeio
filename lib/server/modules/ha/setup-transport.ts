import "server-only";

import { createServer, Agent, request } from "node:https";
import type { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import { z } from "zod";
import { inspectPeerCertificate, type NodeIdentity } from "./node-identity";
import { authenticatedPeer, peerClientOptions, peerServerOptions } from "./peer-tls";
import { assertLocalPrivateEndpoint, parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import { ClusterStateError } from "./state";

/**
 * Pre-admission setup channel: pinned mutual TLS between the primary and a
 * claimed-but-not-yet-admitted standby whose admin consented to automated
 * setup at join time. It only carries setup orchestration (auto-config,
 * preflight measurement, signed admission receipt/ack). Every payload is
 * re-verified by the existing admission/preflight code on receipt; this
 * transport grants no membership, data or workload authority by itself.
 */
export const HA_SETUP_KINDS = ["prepare", "configure", "admission"] as const;
export type HaSetupKind = (typeof HA_SETUP_KINDS)[number];

const MAX_BODY = 256 * 1024;
const DEADLINE_MS = 120_000;
const SETUP_PATH = "/ha/v1/setup";

const messageSchema = z.strictObject({
  version: z.literal(1),
  kind: z.enum(HA_SETUP_KINDS),
  invitationId: z.uuid(),
  fromNodeId: z.uuid(),
  targetNodeId: z.uuid(),
  payload: z.unknown(),
});
export type HaSetupMessage = z.infer<typeof messageSchema>;

export type HaSetupHandler = (message: HaSetupMessage) => Promise<unknown>;

/** Why a setup request did not succeed, in operator-safe terms. The standby
 * only ever reports a reason to the pinned primary after mTLS auth, and
 * only from this fixed list — never free-form error text. */
export type HaSetupRejectionReason =
  | "consent-required" | "invitation-mismatch" | "unreachable" | "rejected";

export class HaSetupRejectedError extends Error {
  constructor(readonly reason: HaSetupRejectionReason) {
    super(`HA setup request rejected: ${reason}`);
    this.name = "HaSetupRejectedError";
  }
}

const REJECTION_REASONS: readonly string[] = [
  "consent-required", "invitation-mismatch", "rejected",
];

function conflict(): never {
  throw new ClusterStateError("conflict");
}

async function readBody(req: AsyncIterable<Buffer>, max: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > max) conflict();
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
  } catch {
    return conflict();
  }
}

/**
 * Standby-side setup listener. Binds the node's private endpoint (the same
 * host/port the control listener will use after admission; the caller closes
 * this before starting that). Only the pinned primary certificate is served.
 */
export async function startHaSetupListener(options: {
  endpoint: PrivateEndpoint;
  local: NodeIdentity;
  peerNodeId: string;
  peerCertificate: string;
  invitationId: string;
  handler: HaSetupHandler;
}): Promise<{ close: () => Promise<void> }> {
  const endpoint = assertLocalPrivateEndpoint(options.endpoint);
  const peer = inspectPeerCertificate(options.peerCertificate, options.peerNodeId);
  const sockets = new Set<Duplex>();
  let attempts = 0;
  const server = createServer(
    {
      ...peerServerOptions(options.local, [peer]),
      handshakeTimeout: 5000,
      maxHeaderSize: 4096,
      headersTimeout: 5000,
      requestTimeout: DEADLINE_MS,
      keepAliveTimeout: 1000,
    },
    async (req, res) => {
      const respond = (status: number, body: unknown) => {
        if (res.destroyed || res.writableEnded) return;
        const text = JSON.stringify(body);
        res.writeHead(status, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "Content-Length": Buffer.byteLength(text),
          Connection: "close",
        });
        res.end(text);
      };
      try {
        attempts++;
        if (attempts > 32 || req.method !== "POST" || req.url !== SETUP_PATH) {
          respond(404, { status: "rejected" });
          return;
        }
        authenticatedPeer(req.socket as TLSSocket, [peer]);
        const parsed = messageSchema.safeParse(await readBody(req, MAX_BODY));
        if (!parsed.success) conflict();
        const message = parsed.data;
        if (
          message.invitationId !== options.invitationId ||
          message.fromNodeId !== options.peerNodeId ||
          message.targetNodeId !== options.local.nodeId
        ) {
          throw new HaSetupRejectedError("invitation-mismatch");
        }
        const result = await options.handler(message);
        respond(200, { status: "ok", result });
      } catch (error) {
        console.error("[ha] setup request rejected:", error instanceof Error ? error.message : "unknown");
        const reason = error instanceof HaSetupRejectedError &&
          REJECTION_REASONS.includes(error.reason) ? error.reason : undefined;
        respond(409, { status: "rejected", ...(reason ? { reason } : {}) });
      }
    },
  );
  server.maxConnections = 4;
  server.maxHeadersCount = 16;
  server.maxRequestsPerSocket = 1;
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  server.on("upgrade", (_req, socket) => socket.destroy());
  server.on("connect", (_req, socket) => socket.destroy());
  let closed: Promise<void> | undefined;
  const close = () => {
    if (!closed) {
      closed = new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      });
    }
    return closed;
  };
  await new Promise<void>((resolve, reject) => {
    const failed = () => reject(new ClusterStateError("conflict"));
    server.once("error", failed);
    server.listen(endpoint.port, endpoint.host, () => {
      server.removeListener("error", failed);
      resolve();
    });
  });
  server.on("error", () => void close());
  return { close };
}

/** Primary-side setup request over pinned mTLS to the standby's listener. */
export async function sendHaSetupMessage(options: {
  endpoint: PrivateEndpoint;
  local: NodeIdentity;
  peerNodeId: string;
  peerCertificate: string;
  invitationId: string;
  kind: HaSetupKind;
  payload: unknown;
}): Promise<unknown> {
  const endpoint = parsePrivateEndpoint(options.endpoint);
  const peer = inspectPeerCertificate(options.peerCertificate, options.peerNodeId);
  const body = JSON.stringify({
    version: 1,
    kind: options.kind,
    invitationId: options.invitationId,
    fromNodeId: options.local.nodeId,
    targetNodeId: options.peerNodeId,
    payload: options.payload,
  } satisfies HaSetupMessage);
  if (Buffer.byteLength(body) > MAX_BODY) conflict();
  const agent = new Agent({ keepAlive: false, maxSockets: 1 });
  try {
    return await new Promise<unknown>((resolve, reject) => {
      // No answer at all (refused, timeout, TLS pin mismatch) is reported
      // as unreachable: the caller cannot distinguish those safely, and
      // the operator next step is the same. An explicit rejection from
      // the authenticated standby keeps its specific reason.
      const failed = (reason: HaSetupRejectionReason = "unreachable") =>
        reject(new HaSetupRejectedError(reason));
      const req = request(
        {
          ...peerClientOptions(options.local, peer),
          host: endpoint.host,
          port: endpoint.port,
          path: SETUP_PATH,
          method: "POST",
          agent,
          maxHeaderSize: 4096,
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
            Connection: "close",
          },
        },
        (res) => {
          readBody(res as AsyncIterable<Buffer>, MAX_BODY)
            .then((parsed) => {
              const reply = parsed as { status?: unknown; result?: unknown; reason?: unknown };
              if (res.statusCode === 200 && reply?.status === "ok") resolve(reply.result);
              else if (typeof reply?.reason === "string" && REJECTION_REASONS.includes(reply.reason)) {
                failed(reply.reason as HaSetupRejectionReason);
              } else failed("rejected");
            })
            .catch(() => failed("rejected"));
        },
      );
      const timer = setTimeout(() => {
        req.destroy();
        failed();
      }, DEADLINE_MS);
      timer.unref();
      req.once("error", () => failed());
      req.once("close", () => clearTimeout(timer));
      req.end(body);
    });
  } finally {
    agent.destroy();
  }
}
