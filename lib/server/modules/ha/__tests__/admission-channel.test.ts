import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { exchangeAdmissionPreflight, startAdmissionPreflightListener } from "../admission-channel";
import { inspectPeerCertificate, NodeIdentityStore } from "../node-identity";

it("exchanges provisional measurements only between the enrolled certificate pair and exact invitation", async () => {
  const root = await mkdtemp(join(tmpdir(), "ha-admission-channel-"));
  const probe = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", resolve);
    });
    const address = probe.address();
    if (!address || typeof address === "string") throw new Error("No test address");
    const endpoint = { host: "127.0.0.1", port: address.port };
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const primary = await new NodeIdentityStore(join(root, "primary")).initialize(randomUUID());
    const standby = await new NodeIdentityStore(join(root, "standby")).initialize(randomUUID());
    const outsider = await new NodeIdentityStore(join(root, "outsider")).initialize(randomUUID());
    const scope = { clusterId: randomUUID(), invitationId: randomUUID(), primaryNodeId: primary.nodeId,
      targetNodeId: standby.nodeId, generation: 1 };
    let allowed = true;
    const client = { local: standby, peer: inspectPeerCertificate(primary.certificate, primary.nodeId),
      scope, endpoint, target: { measured: true }, signal: new AbortController().signal,
      authorize: async () => true };
    const listener = await startAdmissionPreflightListener({
      local: primary, peer: inspectPeerCertificate(standby.certificate, standby.nodeId),
      scope, endpoint, expiresAt: Date.now() + 30_000, authorize: async () => allowed,
      review: async value => ({ reviewed: value }),
    });
    try {
      expect(await exchangeAdmissionPreflight(client)).toEqual({ reviewed: { measured: true } });
      await expect(exchangeAdmissionPreflight({ ...client, scope: { ...scope, invitationId: randomUUID() } })).rejects.toThrow();
      await expect(exchangeAdmissionPreflight({ ...client, local: outsider,
        scope: { ...scope, targetNodeId: outsider.nodeId } })).rejects.toThrow();
      allowed = false;
      await expect(exchangeAdmissionPreflight(client)).rejects.toThrow();
    } finally { await listener.close(); }
  } finally {
    if (probe.listening) await new Promise<void>(resolve => probe.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
