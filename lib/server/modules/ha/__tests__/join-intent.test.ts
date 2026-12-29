import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { encodeJoinCode } from "../join-code";
import { JoinIntentStore } from "../join-intent";
import { inspectPeerCertificate, NodeIdentityStore } from "../node-identity";
import { PairingStore } from "../pairing";
import { newStandaloneState } from "../state";

describe("durable join-side intent", () => {
  it("persists no code or token, binds the local key and blocks retries after uncertain claim", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-intent-"));
    const occupied = createServer(socket => socket.destroy());
    try {
      const state = newStandaloneState();
      const local = await new NodeIdentityStore(join(root, "local")).initialize(state.nodeId);
      const primary = await new NodeIdentityStore(join(root, "primary")).initialize(randomUUID());
      const certificate = inspectPeerCertificate(primary.certificate, primary.nodeId);
      const pairing = new PairingStore(join(root, "pairing"));
      await pairing.initialize();
      const scope = { clusterId: randomUUID(), primaryNodeId: primary.nodeId, generation: 1, primaryCertificatePin: certificate.pin };
      const issued = await pairing.issue(scope);
      // Occupied test port drops TLS; no race with an unrelated local service.
      await new Promise<void>((resolve, reject) => { occupied.once("error", reject); occupied.listen(0, "127.0.0.1", resolve); });
      const address = occupied.address();
      if (!address || typeof address === "string") throw new Error("No test port");
      const code = encodeJoinCode({ ...issued, certificate: primary.certificate, endpoint: { host: "127.0.0.1", port: address.port } });
      const dir = join(root, "intent");
      const store = new JoinIntentStore(dir);
      await store.initialize();
      await expect(store.prepare(code, local, { ...state, nodeId: randomUUID() })).rejects.toMatchObject({ code: "conflict" });
      await store.prepare(code, local, state);
      expect((await store.load())?.status).toBe("prepared");
      const contents = await readFile(join(dir, "join-intent.json"), "utf8");
      expect(contents.includes(code) || contents.includes(issued.token)).toBe(false);
      await store.cancelUnsent(issued.invitation.id);
      expect(await store.load()).toBeNull();
      await store.prepare(code, local, state);
      await expect(store.claim(code, local, state)).rejects.toMatchObject({ code: "outcome-unknown" });
      const restarted = new JoinIntentStore(dir);
      expect((await restarted.load())?.status).toBe("claiming");
      await expect(restarted.claim(code, local, state)).rejects.toMatchObject({ code: "conflict" });
      await expect(restarted.prepare(code, local, state)).rejects.toMatchObject({ code: "conflict" });
      await expect(restarted.cancelUnsent(issued.invitation.id)).rejects.toMatchObject({ code: "conflict" });
      expect(await pairing.pending(scope)).toBeNull();
    } finally {
      await new Promise<void>(resolve => occupied.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
});
