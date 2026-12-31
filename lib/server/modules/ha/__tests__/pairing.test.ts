import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PairingStore, pairingProofPayload, type PairingInvitation, type PairingScope } from "../pairing";

let root: string;
let directory: string;
let store: PairingStore;
let scope: PairingScope;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-pairing-"));
  directory = join(root, "pairing");
  store = new PairingStore(directory);
  scope = { clusterId: randomUUID(), primaryNodeId: randomUUID(), generation: 1, primaryCertificatePin: randomBytes(32).toString("hex") };
  await store.initialize();
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

function proof(invitation: PairingInvitation, token: string, nodeId = randomUUID()) {
  const pair = generateKeyPairSync("ed25519");
  const publicKey = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  return {
    invitationId: invitation.id, token, nodeId, publicKey,
    signature: sign(null, pairingProofPayload(invitation, nodeId, publicKey), pair.privateKey).toString("base64url"),
  };
}

describe("durable provisional pairing", () => {
  it("issues a high-entropy token without persisting the raw secret; accepts proof once across restart", async () => {
    const { invitation, token } = await store.issue(scope);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(await readFile(join(directory, "pairing.json"), "utf8")).not.toContain(token);
    const claim = proof(invitation, token);
    const peer = await new PairingStore(directory).claim(scope, claim);
    expect(peer).toMatchObject({ invitationId: invitation.id, nodeId: claim.nodeId, publicKey: claim.publicKey });
    expect(await store.pending(scope)).toEqual(peer);
    await expect(store.claim(scope, claim)).rejects.toMatchObject({ code: "conflict" });
    await expect(store.issue(scope)).rejects.toMatchObject({ code: "conflict" });
    expect(await readFile(join(directory, "pairing.json"), "utf8")).not.toContain(token);
  });

  it("rejects invalid proof, token, self-pairing and changed primary scope without consuming the invite", async () => {
    const { invitation, token } = await store.issue(scope);
    const claim = proof(invitation, token);
    for (const bad of [
      { ...claim, token: randomBytes(32).toString("base64url") },
      { ...claim, signature: randomBytes(64).toString("base64url") },
      { ...claim, nodeId: randomUUID() },
      { ...claim, publicKey: proof(invitation, token).publicKey },
      { ...claim, invitationId: randomUUID() },
      proof(invitation, token, scope.primaryNodeId),
    ]) await expect(store.claim(scope, bad)).rejects.toMatchObject({ code: "conflict" });
    for (const changed of [
      { ...scope, generation: 2 }, { ...scope, clusterId: randomUUID() },
      { ...scope, primaryNodeId: randomUUID() }, { ...scope, primaryCertificatePin: "0".repeat(64) },
    ]) await expect(store.claim(changed, claim)).rejects.toMatchObject({ code: "conflict" });
    await expect(store.claim(scope, claim)).resolves.toMatchObject({ nodeId: claim.nodeId });
  });

  it("rejects expired invitations, stale transcripts and backward clock jumps", async () => {
    const time = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const first = await store.issue(scope, 1000);
    const claim = proof(first.invitation, first.token);
    time.mockReturnValue(999_999);
    await expect(store.claim(scope, claim)).rejects.toMatchObject({ code: "conflict" });
    time.mockReturnValue(1_001_000);
    await expect(store.claim(scope, claim)).rejects.toMatchObject({ code: "conflict" });
    const next = await store.issue(scope);
    await expect(store.claim(scope, { ...claim, invitationId: next.invitation.id, token: next.token })).rejects.toMatchObject({ code: "conflict" });
  });

  it("allows only one concurrent claim and rejects stale cancellation", async () => {
    const { invitation, token } = await store.issue(scope);
    const results = await Promise.allSettled([
      store.claim(scope, proof(invitation, token)), new PairingStore(directory).claim(scope, proof(invitation, token)),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    await store.cancel(scope, invitation.id);
    const next = await store.issue(scope);
    await expect(store.cancel(scope, invitation.id)).rejects.toMatchObject({ code: "conflict" });
    await expect(store.claim(scope, proof(next.invitation, next.token))).resolves.toBeDefined();
  });

  it("cancels only the exact unused invitation and preserves a racing claim", async () => {
    const first = await store.issue(scope);
    await store.cancelUnclaimed(scope, first.invitation.id);
    const next = await store.issue(scope);
    await expect(store.cancelUnclaimed(scope, first.invitation.id)).rejects.toMatchObject({ code: "conflict" });
    const claim = proof(next.invitation, next.token);
    await store.claim(scope, claim);
    await expect(store.cancelUnclaimed(scope, next.invitation.id)).rejects.toMatchObject({ code: "conflict" });
    expect(await store.pending(scope)).toMatchObject({ nodeId: claim.nodeId });
  });

  it("records recovered setup consent only for the exact pending peer and scope", async () => {
    const { invitation, token } = await store.issue(scope);
    const claim = proof(invitation, token);
    // Paired on an older build: no setup offer in the pending record.
    const peer = await store.claim(scope, claim);
    expect(peer.setup).toBeUndefined();
    expect(await store.enrollmentStatus(scope)).toMatchObject({ status: "pending", autoSetup: false });
    const endpoint = { host: "192.168.1.11", port: 47821 };
    await expect(store.recordSetupConsent(scope, randomUUID(), claim.nodeId, endpoint))
      .rejects.toMatchObject({ code: "conflict" });
    await expect(store.recordSetupConsent(scope, invitation.id, randomUUID(), endpoint))
      .rejects.toMatchObject({ code: "conflict" });
    await expect(store.recordSetupConsent({ ...scope, generation: 2 }, invitation.id, claim.nodeId, endpoint))
      .rejects.toMatchObject({ code: "conflict" });
    await expect(store.recordSetupConsent(scope, invitation.id, claim.nodeId, { host: "x", port: 0 }))
      .rejects.toMatchObject({ code: "invalid" });
    // Failed attempts recorded nothing.
    expect((await store.pending(scope))?.setup).toBeUndefined();
    const recorded = await store.recordSetupConsent(scope, invitation.id, claim.nodeId, endpoint);
    expect(recorded.setup).toEqual({ endpoint, autoSetup: true });
    expect(recorded).toMatchObject({ invitationId: invitation.id, nodeId: claim.nodeId, publicKey: claim.publicKey });
    // Durable across restart, and surfaced to the UI with the setup port.
    const restarted = new PairingStore(directory);
    expect((await restarted.pending(scope))?.setup).toEqual({ endpoint, autoSetup: true });
    expect(await restarted.enrollmentStatus(scope)).toMatchObject({
      status: "pending", autoSetup: true, setupPort: 47821,
    });
  });

  it("fails closed after a missing ledger; does not regenerate record on restart", async () => {
    await rm(join(directory, "pairing.json"));
    await expect(store.initialize()).rejects.toMatchObject({ code: "missing" });
    await expect(store.issue(scope)).rejects.toMatchObject({ code: "missing" });
  });

  it("rejects oversized, unexpected and malformed inputs without leaking submitted secrets", async () => {
    const { invitation, token } = await store.issue(scope);
    const claim = proof(invitation, token);
    const rejected = await store.claim(scope, { ...claim, extra: token })
      .catch((error: unknown) => error) as Error & { code?: string; reason?: string };
    expect(rejected.code).toBe("invalid");
    expect(rejected.message).toMatch(/^HA state: invalid \(pairing\.ts:\d+\)$/);
    expect(rejected.message).not.toContain(token);
    await expect(store.claim(scope, { ...claim, publicKey: "a".repeat(100_000) })).rejects.toMatchObject({ code: "invalid" });
    await expect(store.claim(scope, { ...claim, token: "a".repeat(43) })).rejects.toMatchObject({ code: "invalid" });
    await expect(store.issue(scope, 600_001)).rejects.toMatchObject({ code: "invalid" });
    await expect(store.claim(scope, claim)).resolves.toBeDefined();
  });
});
