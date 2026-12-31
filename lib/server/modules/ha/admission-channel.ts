import "server-only";

import { randomUUID } from "node:crypto";
import { Agent, createServer, request } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import { z } from "zod";
import type { NodeIdentity, PeerCertificate } from "./node-identity";
import { authenticatedPeer, peerClientOptions, peerServerOptions } from "./peer-tls";
import { assertLocalPrivateEndpoint, parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import type { AdmissionScope } from "./preflight-signature";
import { ClusterStateError } from "./state";

const PATH = "/ha/v1/admission/preflight";
const MAX_BODY = 256 * 1024;
const TIMEOUT = 15_000;
const scopeSchema = z.strictObject({
  invitationId: z.uuid(), clusterId: z.uuid(), primaryNodeId: z.uuid(), targetNodeId: z.uuid(),
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
const requestSchema = z.strictObject({
  version: z.literal(1), nonce: z.uuid(), scope: scopeSchema, target: z.unknown(),
});
const responseSchema = z.strictObject({
  version: z.literal(1), nonce: z.uuid(), scope: scopeSchema, source: z.unknown(),
});

function conflict(): never { throw new ClusterStateError("conflict"); }

export type AdmissionChannelContext = {
  local: NodeIdentity;
  peer: PeerCertificate;
  scope: AdmissionScope;
  /** Recheck the exact durable pending grant/intent and generation. */
  authorize: () => Promise<boolean>;
};

function sameScope(a: AdmissionScope, b: AdmissionScope): boolean {
  return a.invitationId === b.invitationId && a.clusterId === b.clusterId &&
    a.primaryNodeId === b.primaryNodeId && a.targetNodeId === b.targetNodeId &&
    a.generation === b.generation;
}

async function assertAuthorized(context: AdmissionChannelContext, role: "source" | "target") {
  const { scope, local, peer } = context;
  scopeSchema.parse(scope);
  if (scope.primaryNodeId === scope.targetNodeId ||
      local.nodeId !== (role === "source" ? scope.primaryNodeId : scope.targetNodeId) ||
      peer.nodeId !== (role === "source" ? scope.targetNodeId : scope.primaryNodeId) ||
      !await context.authorize()) conflict();
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const length = req.headers["content-length"];
  if (req.headers["content-type"] !== "application/json" || req.headers["transfer-encoding"] ||
      typeof length !== "string" || !/^[1-9][0-9]{0,6}$/.test(length) || Number(length) > MAX_BODY) conflict();
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += value.length;
    if (bytes > Number(length) || bytes > MAX_BODY) conflict();
    chunks.push(value);
  }
  if (bytes !== Number(length)) conflict();
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes)));
}

function reply(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  if (Buffer.byteLength(text) > MAX_BODY) conflict();
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store", Connection: "close",
  });
  res.end(text);
}

/** Explicit provisional preflight exchange only. No data, membership, trust
 * or ownership RPC is reachable on this listener. The handler independently
 * verifies signed measurements against the pinned peers and local plan. */
export async function startAdmissionPreflightListener(options: AdmissionChannelContext & {
  endpoint: PrivateEndpoint;
  expiresAt: number;
  review: (target: unknown) => Promise<unknown>;
}): Promise<{ close: () => Promise<void> }> {
  const endpoint = assertLocalPrivateEndpoint(options.endpoint);
  await assertAuthorized(options, "source");
  const ttl = options.expiresAt - Date.now();
  if (!Number.isSafeInteger(ttl) || ttl <= 0 || ttl > 5 * 60_000) conflict();
  const sockets = new Set<Duplex>();
  let closed: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  const server = createServer({
    ...peerServerOptions(options.local, [options.peer]),
    handshakeTimeout: 3000, maxHeaderSize: 4096, headersTimeout: 3000,
    requestTimeout: TIMEOUT, connectionsCheckingInterval: 1000, keepAliveTimeout: 1000,
  }, async (req, res) => {
    if (req.method !== "POST" || req.url !== PATH || busy) {
      reply(res, 409, { status: "rejected" });
      return;
    }
    busy = true;
    try {
      const message = requestSchema.parse(await readBody(req));
      await assertAuthorized(options, "source");
      authenticatedPeer(req.socket as TLSSocket, [options.peer]);
      if (Date.now() >= options.expiresAt || !sameScope(message.scope, options.scope)) conflict();
      const source = await options.review(message.target);
      await assertAuthorized(options, "source");
      authenticatedPeer(req.socket as TLSSocket, [options.peer]);
      if (Date.now() >= options.expiresAt) conflict();
      reply(res, 200, { version: 1, nonce: message.nonce, scope: options.scope, source });
    } catch {
      reply(res, 409, { status: "rejected" });
    } finally { busy = false; }
  });
  server.maxConnections = 4;
  server.maxHeadersCount = 16;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(TIMEOUT, socket => socket.destroy());
  server.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  server.on("upgrade", (_req, socket) => socket.destroy());
  server.on("connect", (_req, socket) => socket.destroy());
  function close(): Promise<void> {
    if (!closed) {
      if (timer) clearTimeout(timer);
      closed = new Promise(resolve => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      });
    }
    return closed;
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
    timer = setTimeout(() => { void close(); }, Math.max(0, options.expiresAt - Date.now()));
    timer.unref();
    return { close };
  } catch { await close(); return conflict(); }
}

/** A provisional target exchanges measurements over mutually authenticated
 * TLS. A response is not approval; the caller must verify its signature,
 * local config binding and compatibility before any admin decision. */
export async function exchangeAdmissionPreflight(options: AdmissionChannelContext & {
  endpoint: PrivateEndpoint;
  target: unknown;
  signal: AbortSignal;
}): Promise<unknown> {
  await assertAuthorized(options, "target");
  const endpoint = parsePrivateEndpoint(options.endpoint);
  const message = { version: 1, nonce: randomUUID(), scope: options.scope, target: options.target };
  const body = JSON.stringify(message);
  if (Buffer.byteLength(body) > MAX_BODY) conflict();
  const agent = new Agent({ keepAlive: false, maxSockets: 1 });
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(TIMEOUT)]);
  try {
    const source = await new Promise<unknown>((resolve, reject) => {
      const req = request({
        ...peerClientOptions(options.local, options.peer),
        host: endpoint.host, port: endpoint.port, path: PATH, method: "POST",
        maxHeaderSize: 4096, agent, signal,
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), Connection: "close" },
      }, async res => {
        try {
          if (res.statusCode !== 200) conflict();
          const parsed = responseSchema.parse(await readBody(res));
          if (parsed.nonce !== message.nonce || !sameScope(parsed.scope, options.scope)) conflict();
          resolve(parsed.source);
        } catch { res.destroy(); reject(new ClusterStateError("conflict")); }
      });
      req.once("error", () => reject(new ClusterStateError("conflict")));
      req.end(body);
    });
    signal.throwIfAborted();
    await assertAuthorized(options, "target");
    return source;
  } finally { agent.destroy(); }
}
