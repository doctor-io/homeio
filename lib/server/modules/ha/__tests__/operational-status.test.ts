import { randomUUID } from "node:crypto";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { markerForState } from "../enrollment-marker";
import { inspectPeerCertificate, NodeIdentityStore } from "../node-identity";
import { probePeerStatus, startPeerStatusListener } from "../operational-status";
import { PrivatePathSelector } from "../private-path-selector";
import { durableRecipientOffer, durableRecipientOpener } from "../secret-envelope";
import { fetchRecipientSealer } from "../recipient-transport";
import type { CheckpointScope } from "../replica-manifest";
import { newStandaloneState, parseClusterState } from "../state";

async function availablePort() {
  const server = createServer();
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const a = server.address();
    if (!a || typeof a === "string") throw new Error("No test listener");
    return a.port;
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

describe("read-only operational peer status", () => {
  it("probes actual pinned mTLS, checks scope and live trust, and selects a verified fallback route", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-status-"));
    try {
      const a = newStandaloneState(), b = newStandaloneState();
      const primary = await new NodeIdentityStore(join(root, "primary")).initialize(a.nodeId);
      const standby = await new NodeIdentityStore(join(root, "standby")).initialize(b.nodeId);
      const primaryCert = inspectPeerCertificate(primary.certificate, primary.nodeId);
      const standbyCert = inspectPeerCertificate(standby.certificate, standby.nodeId);
      const membership = { clusterId: randomUUID(), primaryNodeId: a.nodeId, generation: 2, members: [a.nodeId, b.nodeId] };
      const primaryState = parseClusterState({ ...a, revision: 1, role: "primary", membership });
      let standbyState = parseClusterState({ ...b, revision: 1, role: "standby", membership });
      let standbyMarker = markerForState(standbyState);
      let serverTrust = [primaryCert], clientTrust = [standbyCert];
      const serverContext = { local: standby, pairing: { activeTrust: async () => serverTrust },
        loadState: async () => standbyState, loadMarker: async () => standbyMarker };
      const clientContext = { local: primary, pairing: { activeTrust: async () => clientTrust },
        loadState: async () => primaryState, loadMarker: async () => markerForState(primaryState) };
      const endpoint = { host: "127.0.0.1", port: await availablePort() };
      const recipientRoot = join(root, "recipient-keys");
      await mkdir(recipientRoot, { mode: 0o700 });
      const scope: CheckpointScope = { version: 1, clusterId: membership.clusterId, generation: 2,
        sourceNodeId: a.nodeId, targetNodeId: b.nodeId, checkpointId: randomUUID(), previousCheckpointDigest: null, planDigest: "a".repeat(64) };
      let approvedScope: CheckpointScope | null = scope;
      const listener = await startPeerStatusListener({ ...serverContext, endpoint, recipientAdmission: {
        approvedScope: async () => approvedScope, issue: admitted => durableRecipientOffer(serverContext, recipientRoot, admitted),
      } });
      const signal = new AbortController().signal;
      const probe = (ep = endpoint) => probePeerStatus({ ...clientContext, endpoint: ep, targetNodeId: b.nodeId, signal });
      try {
        expect(await probe()).toMatchObject({ result: "reachable", status: { role: "standby", nodeId: b.nodeId, generation: 2 } });
        const sealer = await fetchRecipientSealer({ ...clientContext, endpoint, scope, signal });
        try {
          const sealed = sealer.seal("rpc-test", "synthetic-checkpoint-data");
          const opener = await durableRecipientOpener(serverContext, recipientRoot, scope, sealer.header);
          try { expect(opener.open("rpc-test", sealed)).toBe("synthetic-checkpoint-data"); } finally { opener.destroy(); }
          await expect(fetchRecipientSealer({ ...clientContext, endpoint, scope: { ...scope, checkpointId: randomUUID() }, signal })).rejects.toMatchObject({ code: "conflict" });
          approvedScope = null;
          await expect(fetchRecipientSealer({ ...clientContext, endpoint, scope, signal })).rejects.toMatchObject({ code: "conflict" });
          approvedScope = scope;
        } finally { sealer.destroy(); }
        const unavailable = { host: "127.0.0.1", port: await availablePort() };
        const selector = new PrivatePathSelector([{ id: "lan", kind: "lan", endpoint: unavailable }, { id: "vpn", kind: "tailscale", endpoint }]);
        expect((await selector.choose(async (path, attempt) => (await probePeerStatus({
          ...clientContext, endpoint: path.endpoint, targetNodeId: b.nodeId, signal: attempt,
        })).result, signal)).id).toBe("vpn");
        // A different key under the same TLS name must never trigger fallback.
        const impostor = await new NodeIdentityStore(join(root, "impostor")).initialize(b.nodeId);
        const wrong = createHttpsServer({ key: impostor.privateKey, cert: impostor.certificate }, (_req, res) => res.end("not trusted"));
        const wrongEndpoint = { host: "127.0.0.1", port: await availablePort() };
        try {
          await new Promise<void>((resolve, reject) => { wrong.once("error", reject); wrong.listen(wrongEndpoint.port, wrongEndpoint.host, resolve); });
          expect(await probe(wrongEndpoint)).toEqual({ result: "identity-mismatch" });
          const failClosed = new PrivatePathSelector([{ id: "wrong", kind: "lan", endpoint: wrongEndpoint }, { id: "vpn", kind: "tailscale", endpoint }]);
          const calls: string[] = [];
          await expect(failClosed.choose(async (path, attempt) => {
            calls.push(path.id);
            return (await probePeerStatus({ ...clientContext, endpoint: path.endpoint, targetNodeId: b.nodeId, signal: attempt })).result;
          }, signal)).rejects.toMatchObject({ code: "conflict" });
          expect(calls).toEqual(["wrong"]);
        } finally { await new Promise<void>(resolve => wrong.close(() => resolve())); }
        standbyState = parseClusterState({ ...standbyState, membership: { ...membership, generation: 3 }, revision: 2 });
        standbyMarker = markerForState(standbyState);
        expect(await probe()).toEqual({ result: "scope-mismatch" });
        standbyState = parseClusterState({ ...b, revision: 1, role: "standby", membership });
        standbyMarker = markerForState(standbyState);
        serverTrust = []; // Existing TLS listener still pins old cert; live trust rejects.
        await expect(fetchRecipientSealer({ ...clientContext, endpoint, scope, signal })).rejects.toMatchObject({ code: "conflict" });
        expect(await probe()).toEqual({ result: "scope-mismatch" });
        serverTrust = [primaryCert];
        clientTrust = [];
        expect(await probe()).toEqual({ result: "scope-mismatch" });
        clientTrust = [standbyCert];
        standbyMarker = { ...standbyMarker, revision: 0 };
        expect(await probe()).toEqual({ result: "scope-mismatch" });
        standbyMarker = markerForState(standbyState);
        await listener.refreshTrust();
        expect(await probe()).toMatchObject({ result: "reachable" });
      } finally { await listener.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
