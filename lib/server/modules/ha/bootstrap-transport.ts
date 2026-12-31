import "server-only";

import { createHash, sign } from "node:crypto";
import { createServer, Agent, request } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { checkServerIdentity } from "node:tls";
import { decodeJoinCode } from "./join-code";
import { inspectPeerCertificate, nodeTlsName, type NodeIdentity } from "./node-identity";
import { type HaSetupOffer, type PairingStore, pairingProofPayload, parsePairingInvitation, type PairingInvitation, type PairingScope } from "./pairing";
import { assertLocalPrivateEndpoint, parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import { ClusterStateError, parseClusterState, type ClusterState } from "./state";

const CLAIM_PATH = "/ha/v1/claim";
const MAX_BODY = 4096;
const MAX_ATTEMPTS = 20;
const DEADLINE_MS = 10_000;

export class BootstrapError extends Error {
  constructor(readonly code: "listen-failed" | "rejected" | "outcome-unknown") {
    super(`HA bootstrap: ${code}`);
    this.name = "BootstrapError";
  }
}

function currentScope(stateInput: unknown, local: NodeIdentity): PairingScope {
  const state = parseClusterState(stateInput);
  if (state.role !== "primary" || state.operation || !state.membership || local.nodeId !== state.nodeId) {
    throw new ClusterStateError("conflict");
  }
  return { clusterId: state.membership.clusterId, primaryNodeId: state.nodeId,
    generation: state.membership.generation,
    primaryCertificatePin: inspectPeerCertificate(local.certificate, local.nodeId).pin };
}
function matches(a: PairingScope, b: PairingScope): boolean {
  return a.clusterId === b.clusterId && a.primaryNodeId === b.primaryNodeId &&
    a.generation === b.generation && a.primaryCertificatePin === b.primaryCertificatePin;
}

async function readRequest(req: IncomingMessage): Promise<unknown> {
  const length = req.headers["content-length"];
  if (req.headers["content-type"] !== "application/json" || req.headers["transfer-encoding"] ||
      typeof length !== "string" || !/^[1-9][0-9]{0,3}$/.test(length) || Number(length) > MAX_BODY) {
    throw new ClusterStateError("invalid");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += data.length;
    if (bytes > Number(length) || bytes > MAX_BODY) throw new ClusterStateError("invalid");
    chunks.push(data);
  }
  if (bytes !== Number(length)) throw new ClusterStateError("invalid");
  try { return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8")); }
  catch { throw new ClusterStateError("invalid"); }
}

function respond(res: ServerResponse, status: number, body: string, callback?: () => void) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    "Content-Type": "application/json", "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body), "Connection": "close",
  });
  res.end(body, callback);
}

/** Explicit, short-lived, single-purpose bootstrap listener. An authenticated
 * local admin must request it; no automatic startup or Homeio route wiring.
 * It only claims a provisional identity, never admits membership or data. */
export async function startBootstrapListener(options: {
  endpoint: PrivateEndpoint;
  local: NodeIdentity;
  invitation: PairingInvitation;
  pairing: PairingStore;
  loadState: () => Promise<ClusterState>;
}): Promise<{ close: () => Promise<void> }> {
  const endpoint = assertLocalPrivateEndpoint(options.endpoint);
  const invitation = parsePairingInvitation(options.invitation);
  const now = Date.now();
  if (now < invitation.issuedAt || now >= invitation.expiresAt ||
      !matches(currentScope(await options.loadState(), options.local), invitation.scope)) {
    throw new ClusterStateError("conflict");
  }

  let attempts = 0;
  let closed: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sockets = new Set<Duplex>();
  const server = createServer({
    key: options.local.privateKey, cert: options.local.certificate,
    minVersion: "TLSv1.3", requestCert: false,
    handshakeTimeout: 5000, maxHeaderSize: 4096, headersTimeout: 5000,
    requestTimeout: DEADLINE_MS, connectionsCheckingInterval: 1000, keepAliveTimeout: 1000,
  }, async (req, res) => {
    if (req.method !== "POST" || req.url !== CLAIM_PATH) {
      respond(res, 404, '{"status":"rejected"}');
      return;
    }
    attempts++;
    if (attempts > MAX_ATTEMPTS || Date.now() >= invitation.expiresAt) {
      respond(res, 429, '{"status":"rejected"}', () => { void close(); });
      return;
    }
    try {
      const input = await readRequest(req);
      if (typeof input !== "object" || input === null ||
          !("invitationId" in input) || input.invitationId !== invitation.id ||
          !("certificate" in input) || typeof input.certificate !== "string") {
        throw new ClusterStateError("invalid");
      }
      const scope = currentScope(await options.loadState(), options.local);
      if (!matches(scope, invitation.scope)) throw new ClusterStateError("conflict");
      await options.pairing.claim(scope, input);
      // Claim and proof are durably stored before acknowledgment. If the
      // response is lost, local admin reconciliation is required, not retry
      // admission or auto-reissue.
      respond(res, 200, '{"status":"pending"}', () => { void close(); });
      if (res.destroyed) void close();
    } catch {
      respond(res, 409, '{"status":"rejected"}', attempts >= MAX_ATTEMPTS ? () => { void close(); } : undefined);
    }
  });
  server.maxConnections = 8;
  server.maxHeadersCount = 16;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(5000, socket => socket.destroy());
  server.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  server.on("checkContinue", (_req, res) => respond(res, 417, '{"status":"rejected"}'));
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
      const failed = () => reject(new BootstrapError("listen-failed"));
      server.once("error", failed);
      server.listen(endpoint.port, endpoint.host, () => {
        server.removeListener("error", failed);
        resolve();
      });
    });
    server.on("error", () => { void close(); });
    timer = setTimeout(() => { void close(); }, Math.max(0, invitation.expiresAt - Date.now()));
    timer.unref();
    return { close };
  } catch {
    await close();
    throw new BootstrapError("listen-failed");
  }
}

/** Use a copy/paste invitation only over the pinned TLS connection to its
 * explicit private IP. No redirects, default global proxy agent or URL token.
 * A network failure has unknown claim outcome; resolve through the primary
 * admin screen rather than automatically issuing another claim. */
export async function claimJoinCode(
  code: unknown, local: NodeIdentity, setup?: HaSetupOffer, peerHost?: string,
): Promise<void> {
  const decoded = decodeJoinCode(code);
  const { invitation, token, certificate } = decoded;
  // Minimal join form: the operator types the primary's IP/hostname; the
  // code still carries the port + pinned certificate, so routing can be
  // corrected (Docker IP change) without weakening identity checks.
  const endpoint = peerHost
    ? parsePrivateEndpoint({ host: peerHost, port: decoded.endpoint.port })
    : decoded.endpoint;
  if (local.nodeId === invitation.scope.primaryNodeId) throw new BootstrapError("rejected");
  const peer = inspectPeerCertificate(local.certificate, local.nodeId);
  const body = JSON.stringify({
    invitationId: invitation.id, token, nodeId: local.nodeId, publicKey: peer.publicKey,
    certificate: local.certificate,
    ...(setup ? { setup } : {}),
    signature: sign(null, pairingProofPayload(invitation, local.nodeId, peer.publicKey, setup), local.privateKey).toString("base64url"),
  });
  if (Buffer.byteLength(body) > MAX_BODY) throw new BootstrapError("rejected");
  const expectedName = nodeTlsName(invitation.scope.primaryNodeId);
  const agent = new Agent({ keepAlive: false, maxSockets: 1 });
  try {
    await new Promise<void>((resolve, reject) => {
      const failed = () => reject(new BootstrapError("outcome-unknown"));
      const req = request({
        host: endpoint.host, port: endpoint.port, path: CLAIM_PATH, method: "POST",
        servername: expectedName, ca: certificate, minVersion: "TLSv1.3",
        rejectUnauthorized: true, agent, maxHeaderSize: 4096,
        checkServerIdentity(host, presented) {
          if (host !== expectedName ||
              createHash("sha256").update(presented.raw).digest("hex") !== invitation.scope.primaryCertificatePin) {
            return new BootstrapError("rejected");
          }
          return checkServerIdentity(expectedName, presented);
        },
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), Connection: "close" },
      }, res => {
        let response = "";
        res.setEncoding("utf8");
        res.on("data", chunk => {
          response += chunk;
          if (Buffer.byteLength(response) > 1024) { res.destroy(); failed(); }
        });
        res.on("error", failed);
        res.on("aborted", failed);
        res.on("end", () => {
          if (res.statusCode === 200 && response === '{"status":"pending"}') resolve();
          else reject(new BootstrapError("rejected"));
        });
      });
      const timer = setTimeout(() => { req.destroy(); failed(); }, DEADLINE_MS);
      timer.unref();
      req.once("error", failed);
      req.once("close", () => clearTimeout(timer));
      req.end(body);
    });
  } finally { agent.destroy(); }
}
