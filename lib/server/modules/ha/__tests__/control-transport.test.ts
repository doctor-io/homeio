import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sendHaControlMessage, startHaControlListener } from "../control-transport";
import { markerForState } from "../enrollment-marker";
import { inspectPeerCertificate, NodeIdentityStore } from "../node-identity";
import { newStandaloneState, parseClusterState } from "../state";

async function availablePort() {
  const server = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test listener");
    return address.port;
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe("HA control transport", () => {
  it("delivers bounded messages over pinned mTLS and rejects revoked peers", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-control-"));
    try {
      const a = newStandaloneState();
      const b = newStandaloneState();
      const primary = await new NodeIdentityStore(join(root, "primary")).initialize(a.nodeId);
      const standby = await new NodeIdentityStore(join(root, "standby")).initialize(b.nodeId);
      const primaryCert = inspectPeerCertificate(primary.certificate, primary.nodeId);
      const standbyCert = inspectPeerCertificate(standby.certificate, standby.nodeId);
      const membership = {
        clusterId: randomUUID(), primaryNodeId: a.nodeId, generation: 2,
        members: [a.nodeId, b.nodeId],
      };
      const primaryState = parseClusterState({ ...a, revision: 1, role: "primary", membership });
      const standbyState = parseClusterState({ ...b, revision: 1, role: "standby", membership });
      let serverTrust = [primaryCert];
      const serverContext = {
        local: standby, pairing: { activeTrust: async () => serverTrust },
        loadState: async () => standbyState, loadMarker: async () => markerForState(standbyState),
      };
      const clientContext = {
        local: primary, pairing: { activeTrust: async () => [standbyCert] },
        loadState: async () => primaryState, loadMarker: async () => markerForState(primaryState),
      };
      const endpoint = { host: "127.0.0.1", port: await availablePort() };
      const seen: string[] = [];
      const listener = await startHaControlListener({
        ...serverContext, endpoint,
        handler: async (message, peerNodeId) => {
          seen.push(`${message.kind}:${peerNodeId}`);
          return { committedDigest: "a".repeat(64) };
        },
      });
      const signal = new AbortController().signal;
      try {
        const result = await sendHaControlMessage({
          ...clientContext, endpoint, targetNodeId: b.nodeId,
          kind: "checkpoint-status", payload: {}, signal,
        });
        expect(result).toEqual({ committedDigest: "a".repeat(64) });
        expect(seen).toEqual([`checkpoint-status:${a.nodeId}`]);
        serverTrust = [];
        await expect(sendHaControlMessage({
          ...clientContext, endpoint, targetNodeId: b.nodeId,
          kind: "handoff-grant", payload: {}, signal,
        })).rejects.toThrow();
      } finally {
        await listener.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
