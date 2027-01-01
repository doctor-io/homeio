import "server-only";

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createServer, Agent, request } from "node:https";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import {
  type DatasetOffer, type DatasetTransferStats,
  validateDatasetOffer, sendDataset, receiveDataset,
} from "./dataset-stream";
import { type CheckpointReceipt, verifyCheckpointReceipt } from "./checkpoint-receipt";
import { readOperationalContext, type OperationalStatusContext } from "./operational-status";
import { authenticatedPeer, peerClientOptions, peerServerOptions } from "./peer-tls";
import { assertLocalPrivateEndpoint, parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import type { ReplicationBudget } from "./resource-budget";
import { type inspectManagedRoot } from "./storage-measure";
import { checkpointOperationAllowed, ClusterStateError, replicaTargetAllowed } from "./state";

type Root = Awaited<ReturnType<typeof inspectManagedRoot>>;
type Context = Awaited<ReturnType<typeof readOperationalContext>>;
const CONTENT_TYPE = "application/vnd.homeio.ha-dataset.v1";
/** Incremental fetch: the receiver POSTs its previous checkpoint manifest
 * (bounded by the offer spool cap) and the sender omits unchanged file
 * bytes. A legacy sender answers 404 to the POST, and the receiver retries
 * with a plain GET full transfer; a legacy receiver's GET is served the
 * legacy full stream. Mixed versions degrade to full transfer, never to a
 * corrupt stream. */
const PREVIOUS_MANIFEST_TYPE = "application/vnd.homeio.ha-previous-manifest.v1";
/** Socket idle bound. Incremental reuse can legitimately idle the socket
 * while the receiver locally copies a large unchanged object (or the sender
 * waits for the next previous-manifest entry), so this is far above the old
 * 30s; the overall operation deadline (MAX_MS) and coordinator signal still
 * bound the transfer, and the peer is pinned-mTLS authenticated. */
const IDLE_MS = 30 * 60_000;
const MAX_MS = 12 * 60 * 60_000;
function reject(): never { throw new ClusterStateError("conflict", "dataset-transfer-conflict"); }

function offerPath(offer: DatasetOffer) {
  return "/ha/v1/dataset/" + createHash("sha256").update(JSON.stringify(offer)).digest("hex");
}

function checkScope(context: Context, offer: DatasetOffer, source: boolean) {
  const { state, trust } = context;
  const { scope } = offer;
  const local = source ? scope.sourceNodeId : scope.targetNodeId;
  const remote = source ? scope.targetNodeId : scope.sourceNodeId;
  if (state.nodeId !== local || (source ? state.role !== "primary" || !checkpointOperationAllowed(state, scope.sourceNodeId, scope.targetNodeId) : !replicaTargetAllowed(state)) ||
      state.membership.clusterId !== scope.clusterId || state.membership.generation !== scope.generation ||
      state.membership.primaryNodeId !== scope.sourceNodeId || !state.membership.members.includes(remote)) reject();
  const peers = trust.filter(peer => peer.nodeId === remote);
  if (peers.length !== 1) reject();
  return peers[0];
}

async function reauthorize(options: OperationalStatusContext, offer: DatasetOffer, initial: Context, source: boolean) {
  const fresh = await readOperationalContext(options);
  const peer = checkScope(fresh, offer, source);
  const original = checkScope(initial, offer, source);
  if (JSON.stringify(fresh.state) !== JSON.stringify(initial.state) || peer.pin !== original.pin) reject();
  return fresh;
}

function denied(res: ServerResponse, code = 409) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(code, { "Content-Length": 0, "Cache-Control": "no-store", Connection: "close" });
  res.end();
}

/** Explicit, read-only, single-dataset private mTLS source. No remote path
 * parameters, generic RPC, implicit activation, or workload mutation. Only
 * a locally approved source/spool/offer and current target may participate.
 * The coordinator holds the source quiescence and durable operation guard.
 */
export async function startReplicaDatasetListener(options: OperationalStatusContext & {
  endpoint: PrivateEndpoint; root: Root; spool: Root; offer: DatasetOffer;
  budget: ReplicationBudget; signal: AbortSignal;
}) {
  const endpoint = assertLocalPrivateEndpoint(options.endpoint);
  const offer = validateDatasetOffer(options.offer);
  const initial = await readOperationalContext(options);
  const intended = checkScope(initial, offer, true);
  options.signal.throwIfAborted();
  const sockets = new Set<Duplex>();
  const controller = new AbortController();
  const signal = AbortSignal.any([options.signal, controller.signal, AbortSignal.timeout(MAX_MS)]);
  let active: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let stats: DatasetTransferStats | null = null;
  const server = createServer({
    ...peerServerOptions(options.local, [intended]), maxHeaderSize: 4096,
    // requestTimeout bounds receiving the entire request; an incremental
    // POST body (previous manifest) is consumed lazily across the whole
    // transfer, so it gets the operation deadline, not the idle bound.
    handshakeTimeout: 5000, headersTimeout: 5000, requestTimeout: MAX_MS,
    connectionsCheckingInterval: 1000, keepAliveTimeout: 1000,
  }, (req, res) => {
    const legacy = req.method === "GET" &&
      req.headers["content-length"] === undefined &&
      req.headers["transfer-encoding"] === undefined;
    const incremental = req.method === "POST" &&
      req.headers["content-type"] === PREVIOUS_MANIFEST_TYPE &&
      req.headers["transfer-encoding"] === undefined &&
      /^[0-9]+$/.test(req.headers["content-length"] ?? "") &&
      Number(req.headers["content-length"]) >= 1 &&
      Number(req.headers["content-length"]) <= offer.maxSpoolBytes;
    if (req.url !== offerPath(offer) || (!legacy && !incremental)) {
      denied(res, 404); return;
    }
    if (active || signal.aborted) { denied(res, 429); return; }
    const operation = serveDataset(req, res, options, offer, initial, signal,
      incremental, value => { stats = value; });
    active = operation;
    void operation.then(() => { if (active === operation) active = undefined; }, () => { if (active === operation) active = undefined; res.destroy(); });
  });
  server.maxConnections = 4;
  server.maxHeadersCount = 12;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(IDLE_MS, socket => socket.destroy());
  server.on("connection", socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  server.on("clientError", (_error, socket) => socket.destroy());
  server.on("checkContinue", (_req, res) => denied(res, 417));
  server.on("upgrade", (_req, socket) => socket.destroy());
  server.on("connect", (_req, socket) => socket.destroy());

  function close(): Promise<void> {
    if (!closing) {
      signal.removeEventListener("abort", abort);
      controller.abort();
      closing = (async () => {
        await new Promise<void>(resolve => {
          server.close(() => resolve());
          for (const socket of sockets) socket.destroy();
        });
        await active;
      })();
    }
    return closing;
  }
  const abort = () => { void close(); };
  try {
    await new Promise<void>((resolve, rejectListen) => {
      const failed = () => rejectListen(new ClusterStateError("conflict", "dataset-transfer-conflict"));
      server.once("error", failed);
      server.listen(endpoint.port, endpoint.host, () => { server.removeListener("error", failed); resolve(); });
    });
    server.on("error", abort);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) { await close(); reject(); }
    return { close, stats: () => stats };
  } catch {
    await close();
    reject();
  }
}

async function serveDataset(req: IncomingMessage, res: ServerResponse,
  options: OperationalStatusContext & { root: Root; spool: Root; budget: ReplicationBudget },
  offer: DatasetOffer, initial: Context, parent: AbortSignal,
  incremental: boolean, onStats: (stats: DatasetTransferStats) => void): Promise<void> {
  const stopped = new AbortController();
  const signal = AbortSignal.any([parent, stopped.signal]);
  const stop = () => stopped.abort();
  const destroy = () => res.destroy();
  res.once("close", stop);
  res.once("error", stop);
  parent.addEventListener("abort", destroy, { once: true });
  const check = async () => {
    signal.throwIfAborted();
    const fresh = await reauthorize(options, offer, initial, true);
    if (authenticatedPeer(req.socket as TLSSocket, fresh.trust).nodeId !== offer.scope.targetNodeId) reject();
  };
  try {
    await check();
    res.writeHead(200, { "Content-Type": CONTENT_TYPE, "Cache-Control": "no-store", Connection: "close" });
    await options.budget.run(signal, check, gate => sendDataset({
      root: options.root, spool: options.spool, offer, gate, signal,
      // The previous manifest is only a reuse hint from the authenticated
      // receiver: every entry is re-validated in sendDataset, and the
      // receiver independently verifies reused objects against the signed
      // manifest, so a lying/corrupt hint can only fail the transfer.
      ...(incremental ? { previousManifest: req as AsyncIterable<Buffer> } : {}),
      onStats,
      write: (bytes, s) => new Promise<void>((resolve, rejectWrite) => {
        if (s.aborted || res.destroyed) { rejectWrite(new ClusterStateError("conflict", "dataset-transfer-conflict")); return; }
        res.write(bytes, error => error ? rejectWrite(error) : resolve());
      }),
    }));
    await check();
    res.end();
  } catch (error) { console.error("[ha] dataset serve failed:", error instanceof Error ? error.stack : error); denied(res); }
  finally { parent.removeEventListener("abort", destroy); }
}

/** Receive a specific locally admitted dataset over pinned mTLS. Signed receipt
 * must be checked before opening the connection; all manifests must still be
 * assembled into its exact checkpoint set and the DB independently verified.
 * Never takes a peer DSN, peer path or direct production target.
 */
export async function fetchReplicaDataset(options: OperationalStatusContext & {
  endpoint: PrivateEndpoint; directory: Root; offer: DatasetOffer; budget: ReplicationBudget;
  receipt: CheckpointReceipt; expected: Parameters<typeof verifyCheckpointReceipt>[2];
  checkCapacity: (signal: AbortSignal) => Promise<void>; signal: AbortSignal;
  /** Committed previous checkpoint staging for this dataset: enables
   * incremental transfer (unchanged bytes reused locally). Missing/corrupt
   * previous manifest or object fails closed; only a legacy sender that
   * does not understand the incremental POST falls back to a full GET. */
  previousDirectory?: Root;
  onStats?: (stats: DatasetTransferStats) => void;
}) {
  const offer = validateDatasetOffer(options.offer);
  const { set } = await verifyCheckpointReceipt(options, options.receipt, options.expected);
  const { datasetId: _datasetId, ...scope } = offer.scope;
  if (JSON.stringify(scope) !== JSON.stringify(set.scope) || offer.summary.entries > set.entries ||
      offer.summary.files > set.files || offer.summary.bytes > set.bytes || offer.summary.largestFile > set.largestFile) reject();
  const endpoint = parsePrivateEndpoint(options.endpoint);
  const initial = await readOperationalContext(options);
  const primary = checkScope(initial, offer, false);
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(MAX_MS)]);
  signal.throwIfAborted();
  const agent = new Agent({ keepAlive: false, maxSockets: 1 });

  const attempt = async (incremental: boolean) => {
    let response: IncomingMessage | undefined;
    let manifest: Awaited<ReturnType<typeof open>> | undefined;
    let pump: Promise<void> | undefined;
    try {
      const headers: Record<string, string> = { Connection: "close" };
      let manifestBytes = 0;
      if (incremental) {
        // Fail closed before any request when the expected previous
        // checkpoint manifest is missing or implausible; receiveDataset
        // re-validates it descriptor-anchored during the transfer.
        manifest = await open(
          join(options.previousDirectory!.path, "manifest.ndjson"),
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        ).catch(() => reject());
        const stat = await manifest.stat();
        if (!stat.isFile() || stat.size < 1 || stat.size > offer.maxSpoolBytes) reject();
        manifestBytes = stat.size;
        headers["Content-Type"] = PREVIOUS_MANIFEST_TYPE;
        headers["Content-Length"] = String(manifestBytes);
      }
      response = await new Promise<IncomingMessage>((resolve, rejectRequest) => {
        const req = request({
          ...peerClientOptions(options.local, primary), host: endpoint.host, port: endpoint.port,
          method: incremental ? "POST" : "GET", path: offerPath(offer), agent, signal,
          maxHeaderSize: 4096, headers,
        }, res => { res.on("error", () => undefined); resolve(res); });
        req.once("error", rejectRequest);
        req.setTimeout(IDLE_MS, () => req.destroy(new ClusterStateError("conflict", "dataset-transfer-conflict")));
        if (incremental && manifest) {
          // Full duplex: upload the previous manifest while the response
          // streams back; the sender merge-joins it lazily, so neither side
          // may wait for the other to finish first.
          const file = manifest;
          pump = (async () => {
            let offset = 0;
            while (offset < manifestBytes) {
              signal.throwIfAborted();
              const buffer = Buffer.alloc(Math.min(64 * 1024, manifestBytes - offset));
              const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
              if (!bytesRead) reject();
              offset += bytesRead;
              if (!req.write(buffer.subarray(0, bytesRead))) {
                await new Promise<void>((resolveDrain, rejectDrain) => {
                  req.once("drain", resolveDrain);
                  req.once("error", rejectDrain);
                  req.once("close", resolveDrain);
                });
              }
            }
            req.end();
          })();
          // A failed upload must tear the response down too, or the sender
          // waits for manifest entries that will never arrive.
          void pump.catch(() => req.destroy(new ClusterStateError("conflict", "dataset-transfer-conflict")));
        } else {
          req.end();
        }
      });
      if (incremental && response.statusCode === 404) {
        // Legacy sender: it rejected the POST before staging anything.
        // Retry once as a legacy full-transfer GET.
        response.destroy();
        await pump?.catch(() => undefined);
        return null;
      }
      if (response.statusCode !== 200 || response.headers["content-type"] !== CONTENT_TYPE ||
          response.headers["content-encoding"] !== undefined) reject();
      const stream = response;
      const result = await options.budget.run(signal, async s => {
        await reauthorize(options, offer, initial, false);
        await options.checkCapacity(s);
      }, gate => receiveDataset({
        stream, directory: options.directory, offer, gate, signal,
        ...(incremental ? { previousDirectory: options.previousDirectory } : {}),
        onStats: options.onStats,
      }));
      if (pump) await pump;
      await reauthorize(options, offer, initial, false);
      signal.throwIfAborted();
      return result;
    } finally {
      response?.destroy();
      await manifest?.close().catch(() => undefined);
    }
  };

  try {
    if (options.previousDirectory) {
      const incremental = await attempt(true);
      if (incremental) return incremental;
    }
    const full = await attempt(false);
    if (!full) reject();
    return full;
  } catch (error) { console.error("[ha] dataset fetch failed:", error instanceof Error ? error.stack : error); reject(); }
  finally { agent.destroy(); }
}
