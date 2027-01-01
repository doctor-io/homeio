import "server-only";

import { randomUUID } from "node:crypto";
import { Agent, createServer, request } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import { z } from "zod";
import { checkpointScopeSchema, type CheckpointScope } from "./replica-manifest";
import type { RecipientKeyOffer } from "./secret-envelope";
import { parseEnrollmentMarker, type EnrollmentMarker } from "./enrollment-marker";
import type { NodeIdentity, PeerCertificate } from "./node-identity";
import type { PairingStore } from "./pairing";
import { authenticatedPeer, peerClientOptions, peerServerOptions } from "./peer-tls";
import { assertLocalPrivateEndpoint, parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import type { ProbeResult } from "./private-path-selector";
import { ClusterStateError, parseClusterState, replicaTargetAllowed, type ClusterState } from "./state";

const PATH = "/ha/v1/status";
export const RECIPIENT_OFFER_PATH = "/ha/v1/recipient-offer";
const MAX_BODY = 1024;
const DEADLINE_MS = 3000;
const id = z.uuid();
const generation = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const peerStatusQuerySchema = z.strictObject({
  version: z.literal(1), nonce: id, clusterId: id, generation,
  fromNodeId: id, targetNodeId: id,
});
const statusSchema = z.strictObject({
  version: z.literal(1), nonce: id, clusterId: id, generation, nodeId: id,
  role: z.enum(["primary", "standby", "quarantined"]), primaryNodeId: id.nullable(),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  operationInProgress: z.boolean(),
});
type Query = z.infer<typeof peerStatusQuerySchema>;
export type PeerStatus = z.infer<typeof statusSchema>;
type Context = {
  state: ClusterState & { membership: NonNullable<ClusterState["membership"]>; role: "primary" | "standby" | "quarantined" };
  trust: PeerCertificate[];
};
export type OperationalStatusContext = {
  local: NodeIdentity;
  pairing: Pick<PairingStore, "activeTrust">;
  loadState: () => Promise<ClusterState>;
  loadMarker: () => Promise<EnrollmentMarker>;
};

function conflict(): never { throw new ClusterStateError("conflict"); }

function operationalState(input: unknown, markerInput: unknown, local: NodeIdentity): Context["state"] {
  const state = parseClusterState(input);
  const marker = parseEnrollmentMarker(markerInput);
  const membership = state.membership;
  if (!membership || (state.role !== "primary" && state.role !== "standby" && state.role !== "quarantined") ||
      state.nodeId !== local.nodeId || marker.nodeId !== state.nodeId ||
      marker.clusterId !== membership.clusterId || marker.generation !== membership.generation ||
      marker.revision !== state.revision) conflict();
  return { ...state, membership, role: state.role as Context["state"]["role"] };
}

/** Read the independent local marker and current durable trust. A status
 * exchange proves peer identity and matching scope, NOT workload ownership.
 * State-changing RPC must have separate fenced/journaled authorization. */
export async function readOperationalContext(options: OperationalStatusContext): Promise<Context> {
  const state = operationalState(await options.loadState(), await options.loadMarker(), options.local);
  const trust = await options.pairing.activeTrust(state);
  const current = operationalState(await options.loadState(), await options.loadMarker(), options.local);
  if (JSON.stringify(state) !== JSON.stringify(current)) conflict();
  return { state, trust };
}

export async function parsePeerBody(req: IncomingMessage): Promise<unknown> {
  const length = req.headers["content-length"];
  if (req.headers["content-type"] !== "application/json" || req.headers["transfer-encoding"] ||
      typeof length !== "string" || !/^[1-9][0-9]{0,3}$/.test(length) || Number(length) > MAX_BODY) conflict();
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += data.length;
    if (bytes > Number(length) || bytes > MAX_BODY) conflict();
    chunks.push(data);
  }
  if (bytes !== Number(length)) conflict();
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes))); }
  catch { return conflict(); }
}

function response(res: ServerResponse, code: number, body: string) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(code, {
    "Content-Type": "application/json", "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body), "Connection": "close",
  });
  res.end(body);
}

export function peerStatusFor(query: Query, context: Context, socket: TLSSocket): PeerStatus {
  const { state, trust } = context;
  const peer = authenticatedPeer(socket, trust);
  const membership = state.membership;
  if (query.fromNodeId !== peer.nodeId || query.targetNodeId !== state.nodeId ||
      query.clusterId !== membership.clusterId ||
      Math.abs(query.generation - membership.generation) > 2 ||
      !membership.members.includes(peer.nodeId)) conflict();
  return { version: 1, nonce: query.nonce, clusterId: membership.clusterId, generation: membership.generation,
    nodeId: state.nodeId, role: state.role, primaryNodeId: membership.primaryNodeId,
    revision: state.revision, operationInProgress: state.operation !== null };
}

export type RecipientAdmission = {
  // Local admission/journal only, never derived from the inbound request.
  // Either an exact pre-approved scope, or a local policy check (plan digest
  // + previous checkpoint from local config/journal) for scopes the source
  // allocates. Both are checked before and after issuing.
  approvedScope?: () => Promise<CheckpointScope | null>;
  admitScope?: (scope: CheckpointScope) => Promise<boolean>;
  issue: (scope: CheckpointScope) => Promise<RecipientKeyOffer>;
};
async function scopeAdmitted(admission: RecipientAdmission, scope: CheckpointScope): Promise<boolean> {
  if (admission.admitScope) return admission.admitScope(scope);
  if (admission.approvedScope) {
    return JSON.stringify(await admission.approvedScope()) === JSON.stringify(scope);
  }
  return false;
}
export async function recipientOfferFor(options: OperationalStatusContext, admission: RecipientAdmission, req: IncomingMessage) {
  const scope = checkpointScopeSchema.parse(await parsePeerBody(req));
  const context = await readOperationalContext(options);
  const peer = authenticatedPeer(req.socket as TLSSocket, context.trust);
  const { state } = context;
  if (!replicaTargetAllowed(state) || peer.nodeId !== scope.sourceNodeId ||
      scope.sourceNodeId !== state.membership.primaryNodeId || scope.targetNodeId !== state.nodeId ||
      scope.clusterId !== state.membership.clusterId || scope.generation !== state.membership.generation ||
      !(await scopeAdmitted(admission, scope))) conflict();
  const offer = await admission.issue(scope);
  const fresh = await readOperationalContext(options);
  if (JSON.stringify(fresh.state) !== JSON.stringify(state) ||
      authenticatedPeer(req.socket as TLSSocket, fresh.trust).nodeId !== peer.nodeId ||
      !(await scopeAdmitted(admission, scope)) ||
      JSON.stringify(offer.scope) !== JSON.stringify(scope)) conflict();
  return offer;
}

/** Explicit operational listener. Read-only unless recipient admission is
 * locally configured for a single checkpoint. No generic RPC, shell, files,
 * application data or role/ownership mutation. It is never started implicitly.
 * Rebuild TLS context after trust updates; every request independently checks
 * fresh authorization even on connections from the previous TLS context. */
export async function startPeerStatusListener(options: OperationalStatusContext & { endpoint: PrivateEndpoint; recipientAdmission?: RecipientAdmission }): Promise<{
  close: () => Promise<void>; refreshTrust: () => Promise<void>;
}> {
  const endpoint = assertLocalPrivateEndpoint(options.endpoint);
  const initial = await readOperationalContext(options);
  const sockets = new Set<Duplex>();
  let closing: Promise<void> | undefined;
  const server = createServer({
    ...peerServerOptions(options.local, initial.trust),
    handshakeTimeout: DEADLINE_MS, maxHeaderSize: 4096, headersTimeout: DEADLINE_MS,
    requestTimeout: DEADLINE_MS, connectionsCheckingInterval: 1000, keepAliveTimeout: 1000,
  }, async (req, res) => {
    if (req.method !== "POST" || (req.url !== PATH && !(req.url === RECIPIENT_OFFER_PATH && options.recipientAdmission))) {
      response(res, 404, '{"status":"rejected"}');
      return;
    }
    try {
      if (req.url === RECIPIENT_OFFER_PATH && options.recipientAdmission) {
        response(res, 200, JSON.stringify(await recipientOfferFor(options, options.recipientAdmission, req)));
        return;
      }
      const query = peerStatusQuerySchema.parse(await parsePeerBody(req));
      const status = peerStatusFor(query, await readOperationalContext(options), req.socket as TLSSocket);
      response(res, 200, JSON.stringify(status));
    } catch { response(res, 409, '{"status":"rejected"}'); }
  });
  server.maxConnections = 8;
  server.maxHeadersCount = 16;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(DEADLINE_MS, socket => socket.destroy());
  server.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  server.on("checkContinue", (_req, res) => response(res, 417, '{"status":"rejected"}'));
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
      server.listen(endpoint.port, endpoint.host, () => { server.removeListener("error", failed); resolve(); });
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

const NETWORK_FAILURES = new Set(["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EADDRNOTAVAIL", "ENETDOWN"]);
function networkResult(error: unknown): Exclude<ProbeResult, "reachable"> {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  // An ambiguous reset/failed TLS alert may reflect a certificate rejection.
  // Only known transport failures justify path fallback.
  return NETWORK_FAILURES.has(code) ? "unreachable" : "identity-mismatch";
}

export type StatusProbe = { result: "reachable"; status: PeerStatus } | { result: Exclude<ProbeResult, "reachable"> };

function validateStatus(input: unknown, query: Query, primaryId: string | null): StatusProbe {
  const parsed = statusSchema.safeParse(input);
  if (!parsed.success) return { result: "scope-mismatch" };
  const status = parsed.data;
  if (status.nodeId !== query.targetNodeId || status.nonce !== query.nonce ||
      status.clusterId !== query.clusterId || status.generation !== query.generation ||
      status.primaryNodeId !== primaryId || (status.role === "primary") !== (status.nodeId === primaryId)) {
    return { result: "scope-mismatch" };
  }
  return { result: "reachable", status };
}

/** Actual private-IP pinned mTLS read-only probe for PrivatePathSelector.
 * No redirects/global proxy, no request retry, bounded body/time. Recheck
 * local scope/trust before returning success to reject concurrent revocation. */
export async function probePeerStatus(options: OperationalStatusContext & {
  endpoint: PrivateEndpoint; targetNodeId: string; signal: AbortSignal;
}): Promise<StatusProbe> {
  options.signal.throwIfAborted();
  const endpoint = parsePrivateEndpoint(options.endpoint);
  const { state, trust } = await readOperationalContext(options);
  const peer = trust.find(item => item.nodeId === options.targetNodeId);
  if (!peer || !state.membership.members.includes(peer.nodeId)) return { result: "scope-mismatch" };
  const query: Query = { version: 1, nonce: randomUUID(), clusterId: state.membership.clusterId,
    generation: state.membership.generation, fromNodeId: state.nodeId, targetNodeId: peer.nodeId };
  const body = JSON.stringify(query);
  const deadline = AbortSignal.timeout(DEADLINE_MS);
  const signal = AbortSignal.any([options.signal, deadline]);
  const agent = new Agent({ keepAlive: false, maxSockets: 1 });
  try {
    const result = await new Promise<StatusProbe>(resolve => {
      const req = request({
        ...peerClientOptions(options.local, peer), host: endpoint.host, port: endpoint.port,
        path: PATH, method: "POST", agent, signal, maxHeaderSize: 4096,
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), Connection: "close" },
      }, res => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", chunk => {
          data += chunk;
          if (Buffer.byteLength(data) > MAX_BODY) { res.destroy(); resolve({ result: "scope-mismatch" }); }
        });
        res.on("aborted", () => resolve({ result: "scope-mismatch" }));
        res.on("error", () => resolve({ result: "scope-mismatch" }));
        res.on("end", () => {
          if (res.statusCode !== 200) { resolve({ result: "scope-mismatch" }); return; }
          try { resolve(validateStatus(JSON.parse(data), query, state.membership.primaryNodeId)); }
          catch { resolve({ result: "scope-mismatch" }); }
        });
      });
      req.once("error", error => resolve({ result: deadline.aborted ? "unreachable" : networkResult(error) }));
      req.end(body);
    });
    options.signal.throwIfAborted();
    if (deadline.aborted) return { result: "unreachable" };
    if (result.result === "reachable") {
      const fresh = await readOperationalContext(options);
      if (JSON.stringify(state) !== JSON.stringify(fresh.state) ||
          !fresh.trust.some(item => item.nodeId === peer.nodeId && item.pin === peer.pin)) return { result: "scope-mismatch" };
    }
    return result;
  } finally { agent.destroy(); }
}
