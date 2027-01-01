import "server-only";

import { createHash, sign } from "node:crypto";
import { createServer, Agent, request } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { checkServerIdentity } from "node:tls";
import { logServerAction } from "@/lib/server/logging/logger";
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
  /**
   * - "unreachable": the claim never reached a computer at `endpoint`
   *   (refused / timed out / no route before the secure connection was
   *   up). Nothing was joined; fixing the address and retrying is safe.
   * - "rejected": a computer answered and said no, or the answering
   *   computer is not the one that made the code (`reason:
   *   "certificate"`). The claim was not recorded.
   * - "outcome-unknown": the claim was sent but the answer was lost.
   *   Only this case needs reconciliation on the main computer.
   */
  constructor(
    readonly code: "listen-failed" | "rejected" | "outcome-unknown" | "unreachable",
    readonly endpoint?: PrivateEndpoint,
    readonly reason?: string,
  ) {
    super(`HA bootstrap: ${code}`);
    this.name = "BootstrapError";
  }
}

function logClaim(
  level: "info" | "warn",
  status: "success" | "error",
  message: string,
  meta: Record<string, unknown>,
) {
  logServerAction({
    level, layer: "service", action: "settings.ha.join.claim",
    status, message, meta,
  });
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
    // Plain join-attempt logging on the main computer: who knocked, and
    // whether the claim was recorded or turned away and why. The join
    // code/token itself is never logged.
    const from = req.socket.remoteAddress ?? "unknown address";
    if (req.method !== "POST" || req.url !== CLAIM_PATH) {
      logClaim("warn", "error",
        `Join attempt from ${from} turned away: it was not a join request. Nothing was joined.`,
        { from, reason: "not-a-join-request" });
      respond(res, 404, '{"status":"rejected"}');
      return;
    }
    attempts++;
    if (attempts > MAX_ATTEMPTS || Date.now() >= invitation.expiresAt) {
      logClaim("warn", "error",
        `Join attempt from ${from} turned away: the join code has expired or too many attempts were made. ` +
        "Create a new join code on this computer and try again.",
        { from, reason: "expired-or-too-many-attempts", attempts });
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
      const nodeId = "nodeId" in input && typeof input.nodeId === "string" ? input.nodeId : undefined;
      logClaim("info", "success",
        `Backup computer at ${from} joined with the join code and is waiting for approval in step 2.`,
        { from, ...(nodeId ? { nodeId } : {}) });
      // Claim and proof are durably stored before acknowledgment. If the
      // response is lost, local admin reconciliation is required, not retry
      // admission or auto-reissue.
      respond(res, 200, '{"status":"pending"}', () => { void close(); });
      if (res.destroyed) void close();
    } catch (error) {
      const reason = error instanceof ClusterStateError ? error.code : "claim-failed";
      logClaim("warn", "error",
        `Join attempt from ${from} was turned away (${reason}): the join code did not match this ` +
        "computer's current pairing, or it was already used. Nothing was joined. " +
        "Create a new join code here and paste it on the backup computer within 10 minutes.",
        { from, reason, attempts });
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
  server.on("clientError", (error, socket) => {
    // A failed secure handshake (wrong computer, port scan, plain HTTP)
    // never becomes a claim — but it must not be silent either: this is
    // the only trace when a join is aimed at the wrong address.
    const from = (socket as { remoteAddress?: string }).remoteAddress ?? "unknown address";
    logClaim("warn", "error",
      `A computer at ${from} tried to connect for joining but the secure connection failed ` +
      `(${(error as NodeJS.ErrnoException).code ?? "handshake failed"}). Nothing was joined. ` +
      "Check the backup computer is joining this computer's address with a fresh join code.",
      { from, reason: (error as NodeJS.ErrnoException).code ?? "handshake-failed" });
    socket.destroy();
  });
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
    logClaim("info", "success",
      `Waiting for the backup computer to join at ${endpoint.host}:${endpoint.port} ` +
      "until the join code expires (10 minutes).",
      { host: endpoint.host, port: endpoint.port });
    return { close };
  } catch {
    await close();
    logClaim("warn", "error",
      `Could not start waiting for the backup computer at ${endpoint.host}:${endpoint.port}. ` +
      "Check that address belongs to this computer and the port is free, then create a new join code.",
      { host: endpoint.host, port: endpoint.port, reason: "listen-failed" });
    throw new BootstrapError("listen-failed", endpoint);
  }
}

/** Use a copy/paste invitation only over the pinned TLS connection to its
 * explicit private IP. No redirects, default global proxy agent or URL token.
 * Failure kinds are kept apart so the operator gets the real next step:
 * unreachable (nothing answered at the address — safe to fix the IP and
 * retry), rejected (a computer answered and said no, or it is not the
 * computer that made the code), and outcome-unknown (the claim was sent
 * but the answer was lost — resolve through the primary admin screen,
 * never by automatically issuing another claim). */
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
  if (local.nodeId === invitation.scope.primaryNodeId) {
    throw new BootstrapError("rejected", endpoint, "own-code");
  }
  const peer = inspectPeerCertificate(local.certificate, local.nodeId);
  const body = JSON.stringify({
    invitationId: invitation.id, token, nodeId: local.nodeId, publicKey: peer.publicKey,
    certificate: local.certificate,
    ...(setup ? { setup } : {}),
    signature: sign(null, pairingProofPayload(invitation, local.nodeId, peer.publicKey, setup), local.privateKey).toString("base64url"),
  });
  if (Buffer.byteLength(body) > MAX_BODY) throw new BootstrapError("rejected", endpoint);
  const expectedName = nodeTlsName(invitation.scope.primaryNodeId);
  const agent = new Agent({ keepAlive: false, maxSockets: 1 });
  logClaim("info", "success",
    `Joining the main computer at ${endpoint.host}:${endpoint.port}…`,
    { host: endpoint.host, port: endpoint.port });
  try {
    await new Promise<void>((resolve, reject) => {
      // The claim counts as sent only once the pinned secure connection
      // is up; anything failing before that never reached the main
      // computer, so it is unreachable/wrong-address, not unknown.
      let secure = false;
      let settled = false;
      const fail = (error: BootstrapError) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      const classify = (error: unknown): BootstrapError => {
        if (error instanceof BootstrapError) return error;
        const errno = (error as NodeJS.ErrnoException | null)?.code;
        if (!secure && errno && /^(ERR_TLS|CERT|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO|HOSTNAME)/.test(errno)) {
          return new BootstrapError("rejected", endpoint, "certificate");
        }
        if (!secure) return new BootstrapError("unreachable", endpoint, errno ?? "connect-failed");
        return new BootstrapError("outcome-unknown", endpoint, errno);
      };
      const req = request({
        host: endpoint.host, port: endpoint.port, path: CLAIM_PATH, method: "POST",
        servername: expectedName, ca: certificate, minVersion: "TLSv1.3",
        rejectUnauthorized: true, agent, maxHeaderSize: 4096,
        checkServerIdentity(host, presented) {
          if (host !== expectedName ||
              createHash("sha256").update(presented.raw).digest("hex") !== invitation.scope.primaryCertificatePin) {
            return new BootstrapError("rejected", endpoint, "certificate");
          }
          return checkServerIdentity(expectedName, presented);
        },
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), Connection: "close" },
      }, res => {
        secure = true;
        let response = "";
        res.setEncoding("utf8");
        res.on("data", chunk => {
          response += chunk;
          if (Buffer.byteLength(response) > 1024) {
            res.destroy();
            fail(new BootstrapError("outcome-unknown", endpoint, "oversized-response"));
          }
        });
        res.on("error", error => fail(classify(error)));
        res.on("aborted", () => fail(new BootstrapError("outcome-unknown", endpoint, "response-lost")));
        res.on("end", () => {
          if (settled) return;
          if (res.statusCode === 200 && response === '{"status":"pending"}') {
            settled = true;
            resolve();
          } else {
            fail(new BootstrapError("rejected", endpoint, `http-${res.statusCode ?? 0}`));
          }
        });
      });
      req.once("socket", socket => {
        socket.once("secureConnect", () => { secure = true; });
      });
      const timer = setTimeout(() => {
        req.destroy();
        fail(secure
          ? new BootstrapError("outcome-unknown", endpoint, "timeout")
          : new BootstrapError("unreachable", endpoint, "timeout"));
      }, DEADLINE_MS);
      timer.unref();
      req.once("error", error => fail(classify(error)));
      req.once("close", () => clearTimeout(timer));
      req.end(body);
    });
    logClaim("info", "success",
      `Joined the main computer at ${endpoint.host}:${endpoint.port}. ` +
      "Approve this computer on the main computer, step 2.",
      { host: endpoint.host, port: endpoint.port });
  } catch (error) {
    const failure = error instanceof BootstrapError
      ? error
      : new BootstrapError("outcome-unknown", endpoint);
    logClaim("warn", "error",
      failure.code === "unreachable"
        ? `Joining failed: no computer answered at ${endpoint.host}:${endpoint.port} ` +
          `(${failure.reason ?? "unreachable"}). Nothing was joined. Check that is the main ` +
          "computer's IP address, it is on with a fresh join code, and the port is not blocked."
        : failure.code === "rejected"
          ? `Joining failed: the computer at ${endpoint.host}:${endpoint.port} turned the join ` +
            `code away (${failure.reason ?? "rejected"}). Nothing was joined.`
          : `Joining was sent to ${endpoint.host}:${endpoint.port} but no answer came back, ` +
            "so it is not known if joining worked. Check the main computer, step 2, before trying again.",
      { host: endpoint.host, port: endpoint.port, reason: failure.reason ?? failure.code });
    throw failure;
  } finally { agent.destroy(); }
}
