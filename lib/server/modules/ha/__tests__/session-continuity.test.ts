import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectPeerCertificate, NodeIdentityStore } from "../node-identity";

/**
 * Session continuity: a cookie signed by one paired computer's node
 * identity verifies on the other against its pinned certificate, with no
 * node secret copied. Standalone installs issue nothing.
 */

let root: string;
const clusterId = randomUUID();
const nodeA = randomUUID();
const nodeB = randomUUID();
const sessionId = randomUUID();
const expires = Math.floor(Date.now() / 1000) + 3600;

async function writeRecord(directory: string, name: string, value: unknown) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, name), JSON.stringify(value), { mode: 0o600 });
}

async function makeNode(
  label: string,
  nodeId: string,
  role: "primary" | "standby",
  peer: { nodeId: string; certificate: string } | null,
) {
  const dir = join(root, label);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const identity = await new NodeIdentityStore(join(dir, "identity")).initialize(nodeId);
  await writeRecord(join(dir, "state"), "state.json", {
    version: 1,
    nodeId,
    revision: 3,
    role,
    membership: {
      clusterId,
      generation: 2,
      primaryNodeId: nodeA,
      members: [nodeA, nodeB],
    },
    operation: null,
  });
  const grants = peer
    ? [{
        status: "active",
        invitationId: randomUUID(),
        peer: inspectPeerCertificate(peer.certificate, peer.nodeId),
        sourceGeneration: 1,
        sourceMembership: "a".repeat(64),
        preflightPlanDigest: "b".repeat(64),
        preflightMeasurementDigest: "c".repeat(64),
        admissionAcknowledged: true,
      }]
    : [];
  await writeRecord(join(dir, "pairing"), "pairing.json", {
    version: 1,
    binding: { clusterId, localNodeId: nodeId },
    session: { status: "empty" },
    grants,
    retired: [],
  });
  return { dir, identity };
}

async function loadContinuityFor(dir: string) {
  vi.resetModules();
  vi.stubEnv("HOMEIO_HA_ENABLED", "true");
  vi.stubEnv("HOMEIO_HA_STATE_DIR", dir);
  const mod = await import("../session-continuity");
  mod.resetHaSessionContinuityCacheForTests();
  return mod;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-session-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

describe("ha session continuity", () => {
  it("verifies on the paired computer and rejects tampering and strangers", async () => {
    const a = await makeNode("a", nodeA, "primary", null);
    const b = await makeNode("b", nodeB, "standby", {
      nodeId: nodeA,
      certificate: a.identity.certificate,
    });
    // Give A trust in B too, for the switch-back direction.
    const aFull = await makeNode("a2", nodeA, "primary", {
      nodeId: nodeB,
      certificate: b.identity.certificate,
    });
    void aFull;

    const onA = await loadContinuityFor(a.dir);
    const token = await onA.issueHaSessionToken(sessionId, expires);
    expect(token).toMatch(/^ha1\./);
    expect(await onA.verifyHaSessionToken(token)).toMatchObject({
      sessionId,
      issuerNodeId: nodeA,
    });

    const onB = await loadContinuityFor(b.dir);
    expect(await onB.verifyHaSessionToken(token)).toMatchObject({
      sessionId,
      issuerNodeId: nodeA,
    });
    // Tampered session id and expired tokens never verify.
    expect(
      await onB.verifyHaSessionToken(token!.replace(sessionId, randomUUID())),
    ).toBeNull();
    const expired = await onA.issueHaSessionToken(
      sessionId,
      Math.floor(Date.now() / 1000) - 10,
    );
    expect(await onB.verifyHaSessionToken(expired)).toBeNull();
    expect(await onB.verifyHaSessionToken("ha1.nope")).toBeNull();
    expect(await onB.verifyHaSessionToken(null)).toBeNull();

    // Switch back: B issues, A (with trust in B) verifies.
    const tokenB = await onB.issueHaSessionToken(sessionId, expires);
    const onA2 = await loadContinuityFor(aFull.dir);
    // a2 has a fresh identity for nodeA, but trust in B is what matters.
    expect(await onA2.verifyHaSessionToken(tokenB)).toMatchObject({
      sessionId,
      issuerNodeId: nodeB,
    });
  });

  it("issues nothing when HA is off or the computer is standalone", async () => {
    vi.resetModules();
    vi.stubEnv("HOMEIO_HA_ENABLED", "false");
    vi.stubEnv("HOMEIO_HA_STATE_DIR", join(root, "missing"));
    const off = await import("../session-continuity");
    off.resetHaSessionContinuityCacheForTests();
    expect(await off.issueHaSessionToken(sessionId, expires)).toBeNull();
    expect(await off.verifyHaSessionToken("ha1.x")).toBeNull();
  });
});
