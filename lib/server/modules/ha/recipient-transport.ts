import "server-only";

import { Agent, request } from "node:https";
import { createSecretSealer } from "./secret-envelope";
import { readOperationalContext, RECIPIENT_OFFER_PATH, type OperationalStatusContext } from "./operational-status";
import { parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import { peerClientOptions } from "./peer-tls";
import { checkpointScopeSchema, type CheckpointScope } from "./replica-manifest";
import { checkpointOperationAllowed, ClusterStateError } from "./state";

const MAX_BODY = 2048;
function conflict(): never { throw new ClusterStateError("conflict"); }

/** One admitted mTLS request on the existing private listener. No retry,
 * fallback on identity failure, redirects, extra listener or private-key
 * transfer. The resulting sealer validates the signed offer, freshness,
 * current membership and exact checkpoint scope before any data capture.
 */
export async function fetchRecipientSealer(options: OperationalStatusContext & {
  endpoint: PrivateEndpoint; scope: CheckpointScope; signal: AbortSignal;
}) {
  const endpoint = parsePrivateEndpoint(options.endpoint);
  const scope = checkpointScopeSchema.parse(options.scope);
  const { state, trust } = await readOperationalContext(options);
  const peer = trust.find(item => item.nodeId === scope.targetNodeId);
  if (!peer || state.role !== "primary" || !checkpointOperationAllowed(state, scope.sourceNodeId, scope.targetNodeId) || state.nodeId !== scope.sourceNodeId ||
      state.membership.primaryNodeId !== scope.sourceNodeId || state.membership.clusterId !== scope.clusterId ||
      state.membership.generation !== scope.generation || !state.membership.members.includes(peer.nodeId)) conflict();
  const body = JSON.stringify(scope);
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(3000)]);
  const agent = new Agent({ keepAlive: false, maxSockets: 1 });
  try {
    const offer = await new Promise<unknown>((resolve, reject) => {
      const req = request({ ...peerClientOptions(options.local, peer), host: endpoint.host, port: endpoint.port,
        path: RECIPIENT_OFFER_PATH, method: "POST", agent, signal, maxHeaderSize: 4096,
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), Connection: "close" } }, res => {
        if (res.statusCode !== 200 || res.headers["content-type"] !== "application/json") {
          res.destroy(); reject(new ClusterStateError("conflict")); return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", chunk => {
          bytes += chunk.length;
          if (bytes > MAX_BODY) { res.destroy(); reject(new ClusterStateError("conflict")); return; }
          chunks.push(chunk);
        });
        res.once("aborted", () => reject(new ClusterStateError("conflict")));
        res.once("error", reject);
        res.once("end", () => {
          try { resolve(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes)))); }
          catch { reject(new ClusterStateError("conflict")); }
        });
      });
      req.once("error", reject);
      req.end(body);
    });
    signal.throwIfAborted();
    return await createSecretSealer(options, offer, scope);
  } catch { return conflict(); }
  finally { agent.destroy(); }
}
