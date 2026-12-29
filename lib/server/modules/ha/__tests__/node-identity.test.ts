import { randomBytes, randomUUID, sign } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindPairedCertificate, inspectPeerCertificate, NodeIdentityStore, nodeTlsName } from "../node-identity";
import { PairingStore, pairingProofPayload } from "../pairing";

let root: string;
let directory: string;
let nodeId: string;
let store: NodeIdentityStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-identity-"));
  directory = join(root, "identity");
  nodeId = randomUUID();
  store = new NodeIdentityStore(directory);
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

describe("pinned node identity", () => {
  it("generates distinct local identities, persists them with private mode, and rejects a different node ID", async () => {
    const first = await store.initialize(nodeId);
    const secondId = randomUUID();
    const second = await new NodeIdentityStore(join(root, "other")).initialize(secondId);
    expect(inspectPeerCertificate(first.certificate, nodeId).pin).not.toEqual(inspectPeerCertificate(second.certificate, secondId).pin);
    expect(JSON.stringify(await new NodeIdentityStore(directory).load(nodeId)) === JSON.stringify(first)).toBe(true);
    expect(JSON.stringify(await store.initialize(nodeId)) === JSON.stringify(first)).toBe(true);
    expect((await stat(join(directory, "identity.json"))).mode & 0o777).toBe(0o600);
    expect(await readdir(directory)).toEqual(["identity.json"]);
    await expect(store.initialize(secondId)).rejects.toMatchObject({ code: "conflict" });
    expect(() => inspectPeerCertificate(first.certificate, secondId)).toThrow("HA state: invalid");
    expect(nodeTlsName(nodeId)).toMatch(/^node-[0-9a-f-]+\.homeio\.invalid$/);
  });

  it("binds an actual certificate to the signed provisional peer and rejects another key under the same node name", async () => {
    const identity = await store.initialize(nodeId);
    const credential = inspectPeerCertificate(identity.certificate, nodeId);
    const pairing = new PairingStore(join(root, "pairing"));
    await pairing.initialize();
    const scope = { clusterId: randomUUID(), primaryNodeId: randomUUID(), generation: 1, primaryCertificatePin: randomBytes(32).toString("hex") };
    const { invitation, token } = await pairing.issue(scope);
    const peer = await pairing.claim(scope, {
      invitationId: invitation.id, token, nodeId, publicKey: credential.publicKey,
      signature: sign(null, pairingProofPayload(invitation, nodeId, credential.publicKey), identity.privateKey).toString("base64url"),
    });
    expect(bindPairedCertificate(peer, identity.certificate)).toEqual(credential);
    const other = await new NodeIdentityStore(join(root, "other")).initialize(nodeId);
    expect(() => bindPairedCertificate(peer, other.certificate)).toThrow("HA state: conflict");
  });

  it("rejects mismatched private keys, malformed certificate content and expired identities", async () => {
    const first = await store.initialize(nodeId);
    const other = await new NodeIdentityStore(join(root, "other")).initialize(randomUUID());
    expect(() => inspectPeerCertificate(first.certificate + other.certificate, nodeId)).toThrow("HA state: invalid");
    const record = join(directory, "identity.json");
    const original = await readFile(record, "utf8");
    await writeFile(record, JSON.stringify({ ...first, privateKey: other.privateKey }));
    await expect(store.load(nodeId)).rejects.toMatchObject({ code: "invalid" });
    await writeFile(record, original);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 366 * 86400_000);
    await expect(store.load(nodeId)).rejects.toMatchObject({ code: "invalid" });
  });

  it("never rotates or regenerates a missing local key automatically", async () => {
    await store.initialize(nodeId);
    await rm(join(directory, "identity.json"));
    await expect(store.initialize(nodeId)).rejects.toMatchObject({ code: "missing" });
  });
});
