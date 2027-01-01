import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createHttpsServer } from "node:https";
import { createServer } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auditReasonFor } from "../audit";
import { BootstrapError, claimJoinCode } from "../bootstrap-transport";
import {
  discoverHaPeers, localAddresses, parseDefaultRouteInterface,
  preferredLocalHost, resolveOwnHost,
} from "../discovery";
import { encodeJoinCode } from "../join-code";
import { JoinIntentStore } from "../join-intent";
import { inspectPeerCertificate, NodeIdentityStore } from "../node-identity";
import { PairingStore } from "../pairing";
import { plainHaError } from "../plain-error";
import { validateRecipientRequest } from "../recipient-admission";
import { ClusterStateError, newStandaloneState } from "../state";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const iface = (address: string): NetworkInterfaceInfo => ({
  address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00",
  internal: false, cidr: `${address}/24`,
});

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  await new Promise<void>(resolve => server.close(() => resolve()));
  return address.port;
}

describe("own-IP auto-detect (lab: primary .5, standby .6)", () => {
  it("HOMEIO_HA_LISTEN_HOST wins exactly over every interface address", () => {
    const addresses = localAddresses(() => ({
      eth0: [iface("172.28.0.6")],
      docker0: [iface("172.17.0.1")],
    }));
    expect(resolveOwnHost({ envHost: "172.28.0.5", addresses })).toBe("172.28.0.5");
    expect(resolveOwnHost({ envHost: " 172.28.0.5 ", addresses })).toBe("172.28.0.5");
  });

  it("without env, real LAN beats docker bridge and Tailscale; bridge is last", () => {
    const addresses = localAddresses(() => ({
      docker0: [iface("172.17.0.1")],
      "br-abc123": [iface("172.18.0.1")],
      eth0: [iface("192.168.1.10")],
      tailscale0: [iface("100.64.0.9")],
    }));
    expect(addresses.map(a => a.host)).toEqual([
      "192.168.1.10", "100.64.0.9", "172.17.0.1", "172.18.0.1",
    ]);
    expect(preferredLocalHost(addresses)).toBe("192.168.1.10");
    // Bridge-only host still gets its bridge address as a last resort.
    expect(preferredLocalHost(localAddresses(() => ({
      docker0: [iface("172.17.0.1")],
    })))).toBe("172.17.0.1");
  });

  it("default-route interface wins; its address is the peer-reachable one", () => {
    const route = [
      "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT",
      "eth0\t00000000\t01001AC8\t0003\t0\t0\t100\t00000000\t0\t0\t0",
      "wlan0\t00000000\t0101A8C0\t0003\t0\t0\t600\t00000000\t0\t0\t0",
      "docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0",
    ].join("\n");
    expect(parseDefaultRouteInterface(route)).toBe("eth0");
    const addresses = localAddresses(() => ({
      eth0: [iface("172.28.0.5")],
      wlan0: [iface("192.168.1.10")],
    }));
    // Lowest LAN IP would pick 172.28.0.5 anyway; default route via
    // wlan0 must pick the Wi-Fi address the peer can route back to.
    expect(preferredLocalHost(addresses, "wlan0")).toBe("192.168.1.10");
    expect(preferredLocalHost(addresses, "eth0")).toBe("172.28.0.5");
  });

  it("discovery never reports this computer's own (env) address as a peer", async () => {
    const result = await discoverHaPeers({
      interfaces: () => ({ eth0: [iface("172.28.0.5")] }),
      envHost: "172.28.0.5",
      runTailscale: async () => null,
      // Everything answers, including this computer and the standby.
      probe: async () => true,
    });
    expect(result.candidates.map(c => c.host)).not.toContain("172.28.0.5");
    expect(result.candidates.map(c => c.host)).toContain("172.28.0.6");
    // Env address not present in interface enumeration is excluded too.
    const published = await discoverHaPeers({
      interfaces: () => ({ eth0: [iface("172.28.0.5")] }),
      envHost: "172.28.0.6",
      runTailscale: async () => null,
      probe: async () => true,
    });
    expect(published.candidates.map(c => c.host)).not.toContain("172.28.0.6");
  });

  it("setup defaults use the pinned env address, and join rejects own IP", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-ownip-"));
    try {
      vi.stubEnv("HOMEIO_HA_ENABLED", "true");
      vi.stubEnv("HOMEIO_HA_STATE_DIR", root);
      vi.stubEnv("HOMEIO_HA_LISTEN_HOST", "172.28.0.6");
      const service = await import("../service");
      const defaults = await service.getHaSetupDefaults();
      expect(defaults).toMatchObject({
        localHost: "172.28.0.6", localHostAutoDetected: false,
      });
      // Standby (.6) joining its own address: plain refusal, no records.
      await expect(service.claimHaJoinCode("homeio-ha-v1.invalid", {
        peerHost: "172.28.0.6",
      })).rejects.toThrow(/That is this computer's own address \(172\.28\.0\.6\)/);
      // A join code must carry the pinned own address, not the peer's.
      await service.createHaCluster();
      await expect(service.issueHaJoinCode({ host: "172.28.0.5", port: 47821 }))
        .rejects.toThrow(/not this computer's address.*172\.28\.0\.6/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("join claim failure kinds", () => {
  async function fixture(root: string, port: number) {
    const primary = await new NodeIdentityStore(join(root, "primary"))
      .initialize(randomUUID());
    const standbyState = newStandaloneState();
    const standby = await new NodeIdentityStore(join(root, "standby"))
      .initialize(standbyState.nodeId);
    const pairing = new PairingStore(join(root, "pairing"));
    await pairing.initialize();
    const scope = {
      clusterId: randomUUID(), primaryNodeId: primary.nodeId, generation: 1,
      primaryCertificatePin: inspectPeerCertificate(primary.certificate, primary.nodeId).pin,
    };
    const issued = await pairing.issue(scope);
    const code = encodeJoinCode({
      ...issued, certificate: primary.certificate,
      endpoint: { host: "127.0.0.1", port },
    });
    return { primary, standby, standbyState, code };
  }

  it("unreachable claim names the address, clears intent, retry with fixed IP works", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-unreachable-"));
    try {
      const port = await closedPort();
      const { standby, standbyState, code } = await fixture(root, port);
      const intent = new JoinIntentStore(join(root, "intent"));
      await intent.initialize();
      await intent.prepare(code, standby, standbyState);
      const error = await intent.claim(code, standby, standbyState)
        .catch((e: unknown) => e) as BootstrapError;
      expect(error).toMatchObject({
        code: "unreachable", endpoint: { host: "127.0.0.1", port },
      });
      const plain = plainHaError(error, "Joining");
      expect(plain.code).toBe("ha_unreachable");
      expect(plain.message).toContain(`127.0.0.1:${port}`);
      expect(plain.message).toMatch(/nothing was joined/i);
      expect(plain.message).toMatch(/firewall/);
      expect(plain.message).not.toMatch(/does not know if joining worked/);
      // Definite failure: intent discarded, so fixing the IP and
      // preparing again (different endpoint) is not blocked.
      expect(await intent.load()).toBeNull();
      await intent.prepare(code, standby, standbyState, "127.0.0.2");
      expect((await intent.load())?.endpoint.host).toBe("127.0.0.2");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("response lost after sending stays outcome-unknown and claiming", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-lost-"));
    let server: ReturnType<typeof createHttpsServer> | undefined;
    try {
      const port = await closedPort();
      const { primary, standby, standbyState, code } = await fixture(root, port);
      server = createHttpsServer(
        { key: primary.privateKey, cert: primary.certificate, minVersion: "TLSv1.3" },
        (req, res) => {
          req.resume();
          req.once("end", () => res.destroy());
        },
      );
      await new Promise<void>(resolve => server!.listen(port, "127.0.0.1", resolve));
      const intent = new JoinIntentStore(join(root, "intent"));
      await intent.initialize();
      await intent.prepare(code, standby, standbyState);
      const error = await intent.claim(code, standby, standbyState)
        .catch((e: unknown) => e) as BootstrapError;
      expect(error.code).toBe("outcome-unknown");
      expect(error.endpoint).toEqual({ host: "127.0.0.1", port });
      const plain = plainHaError(error, "Joining");
      expect(plain.message).toContain(`127.0.0.1:${port}`);
      expect(plain.message).toMatch(/does not know if joining worked/);
      expect((await intent.load())?.status).toBe("claiming");
    } finally {
      await new Promise<void>(resolve => server?.close(() => resolve()) ?? resolve());
      await rm(root, { recursive: true, force: true });
    }
  });

  it("wrong computer answering is rejected as certificate, not unknown", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-wrong-"));
    let server: ReturnType<typeof createHttpsServer> | undefined;
    try {
      const port = await closedPort();
      const { standby, code } = await fixture(root, port);
      // A different Homeio node answers at that address (e.g. own/standby).
      const other = await new NodeIdentityStore(join(root, "other"))
        .initialize(randomUUID());
      server = createHttpsServer(
        { key: other.privateKey, cert: other.certificate, minVersion: "TLSv1.3" },
        (_req, res) => res.end("{}"),
      );
      await new Promise<void>(resolve => server!.listen(port, "127.0.0.1", resolve));
      const error = await claimJoinCode(code, standby)
        .catch((e: unknown) => e) as BootstrapError;
      expect(error).toMatchObject({ code: "rejected", reason: "certificate" });
      expect(plainHaError(error, "Joining").message)
        .toMatch(/not the main computer that made this join code/);
    } finally {
      await new Promise<void>(resolve => server?.close(() => resolve()) ?? resolve());
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("sync/switch conflict sub-reasons (app installed after approve)", () => {
  it("every conflict carries an exact reason, never a bare conflict", () => {
    const bare = new ClusterStateError("conflict");
    expect(bare.reason).toMatch(/\.ts:\d+$/);
    expect(bare.message).toContain(bare.reason);
    const plain = plainHaError(bare, "Copying the latest data");
    expect(plain.reason).toBe(bare.reason);
    expect(plain.message).toContain(`[reason: ${bare.reason}]`);
  });

  it("peer checkpoint pending and plan mismatch explain themselves", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-sync-reason-"));
    try {
      vi.stubEnv("HOMEIO_HA_ENABLED", "true");
      vi.stubEnv("HOMEIO_HA_STATE_DIR", root);
      const service = await import("../service");
      const pending = (() => {
        try {
          service.parsePeerCheckpointStatus({
            committedCheckpointDigest: null, pending: true,
          });
        } catch (error) { return error as ClusterStateError; }
        throw new Error("expected throw");
      })();
      expect(pending.reason).toBe("peer-checkpoint-pending");
      // A long plain-error progress message from the other computer
      // must not make its whole checkpoint status unverifiable.
      const digest = "a".repeat(64);
      expect(service.parsePeerCheckpointStatus({
        committedCheckpointDigest: digest, pending: false,
        progress: {
          active: false, stage: "failed", direction: "receiving",
          percent: null, bytesTransferred: 0, bytesTotal: null,
          filesTransferred: null, filesTotal: null,
          speedBytesPerSecond: null, etaSeconds: null,
          currentLabel: null, startedAtMs: null, updatedAtMs: 1,
          message: "x".repeat(1500),
        },
        schedule: { replicationIntervalMinutes: 2, nextCopyAtMs: null },
      })).toBe(digest);
      // Same module instance as the re-imported service (resetModules).
      const { plainHaError: plainFresh } = await import("../plain-error");
      const plain = plainFresh(pending, "Copying the latest data");
      expect(plain.message).toMatch(/unfinished copy/);
      expect(plain.message).toContain("[reason: peer-checkpoint-pending]");
      expect(auditReasonFor(pending.reason)).toBe("checkpoint-pending");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("recipient plan mismatch (app folders added on one side) is exact", () => {
    const state = {
      ...newStandaloneState(), role: "standby" as const, revision: 1,
      membership: {
        clusterId: randomUUID(), generation: 1,
        primaryNodeId: randomUUID(), members: [] as string[],
      },
    };
    state.membership.members = [state.nodeId, state.membership.primaryNodeId];
    const scope = {
      version: 1, clusterId: state.membership.clusterId, generation: 1,
      sourceNodeId: state.membership.primaryNodeId, targetNodeId: state.nodeId,
      checkpointId: randomUUID(), previousCheckpointDigest: null,
      planDigest: "a".repeat(64),
    };
    let error: ClusterStateError | undefined;
    try {
      validateRecipientRequest(scope, state, state.membership.primaryNodeId, {
        peerNodeId: state.membership.primaryNodeId, planDigest: "b".repeat(64),
      });
    } catch (e) { error = e as ClusterStateError; }
    expect(error?.reason).toBe("plan-digest-mismatch");
    const plain = plainHaError(error, "Copying the latest data");
    expect(plain.message).toMatch(/app was installed after approval/);
    expect(plain.message).toContain("[reason: plan-digest-mismatch]");
    expect(auditReasonFor(error?.reason)).toBe("plan-mismatch");
  });

  it("switch grant mismatch and app-not-stopped have plain next steps", () => {
    const grant = plainHaError(
      new ClusterStateError("conflict", "switch-grant-mismatch"),
      "Switching computers",
    );
    expect(grant.message).toMatch(/signed switch grant did not match/);
    expect(grant.message).toContain("[reason: switch-grant-mismatch]");
    const app = plainHaError(
      new ClusterStateError("conflict", "app-not-stopped", "memos=running"),
      "Copying the latest data",
    );
    expect(app.message).toMatch(/an app did not stop/);
    expect(app.message).toContain("memos=running");
    expect(auditReasonFor("app-not-stopped")).toBe("app-not-stopped");
  });
});
