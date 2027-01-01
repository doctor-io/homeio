import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { assertLocalPrivateEndpoint, isPrivateAddress, parsePrivateEndpoint } from "../private-endpoint";
import { decodeJoinCode, encodeJoinCode } from "../join-code";
import { inspectPeerCertificate, NodeIdentityStore } from "../node-identity";
import { PairingStore } from "../pairing";

describe("explicit private paths and join codes", () => {
  it("accepts literal LAN/Tailscale-class/ULA addresses and rejects public, wildcard, hostname and ambiguous paths", () => {
    for (const host of ["10.1.2.3", "192.168.1.9", "172.16.0.2", "172.31.255.254", "100.64.0.1", "100.127.255.254", "fd7a:115c:a1e0::1", "fc00::2", "127.0.0.1", "::1"]) {
      expect(isPrivateAddress(host)).toBe(true);
    }
    for (const host of ["0.0.0.0", "::", "8.8.8.8", "172.32.1.1", "100.128.0.1", "169.254.1.2", "fe80::1%eth0", "::ffff:192.168.1.2", "2001:db8::1", "homeio.local", "127.1", "10.1.1.1/8", "https://10.0.0.1"]) {
      expect(isPrivateAddress(host)).toBe(false);
    }
    expect(() => parsePrivateEndpoint({ host: "10.1.2.3", port: 0 })).toThrow("HA state: invalid");
    expect(() => parsePrivateEndpoint({ host: "10.1.2.3", port: 9443, path: "/secret" })).toThrow("HA state: invalid");
    expect(assertLocalPrivateEndpoint({ host: "127.0.0.1", port: 9443 })).toEqual({ host: "127.0.0.1", port: 9443 });
    expect(() => assertLocalPrivateEndpoint({ host: "10.254.254.253", port: 9443 })).toThrow("HA state: conflict");
  });

  it("round-trips a bounded copy/paste code, rejects wrong certificates, public destinations and expiration", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-join-"));
    try {
      const local = await new NodeIdentityStore(join(root, "primary")).initialize(randomUUID());
      const certificate = inspectPeerCertificate(local.certificate, local.nodeId);
      const store = new PairingStore(join(root, "pairing"));
      await store.initialize();
      const issued = await store.issue({
        clusterId: randomUUID(), primaryNodeId: local.nodeId, generation: 1, primaryCertificatePin: certificate.pin,
      });
      const input = { ...issued, certificate: local.certificate, endpoint: { host: "100.100.10.2", port: 9443 } };
      const code = encodeJoinCode(input);
      expect(code.startsWith("homeio-ha-v1.")).toBe(true);
      // Test secrets are generated per run; do not print them on assertion failure.
      expect(JSON.stringify(decodeJoinCode(code)) === JSON.stringify(input)).toBe(true);
      const other = await new NodeIdentityStore(join(root, "other")).initialize(local.nodeId);
      expect(() => encodeJoinCode({ ...input, certificate: other.certificate })).toThrow("HA state: invalid");
      expect(() => encodeJoinCode({ ...input, endpoint: { host: "8.8.8.8", port: 9443 } })).toThrow("HA state: invalid");
      expect(() => decodeJoinCode(code + "=")).toThrow("HA state: invalid");
      expect(() => decodeJoinCode("homeio-ha-v1." + "a".repeat(9000))).toThrow("HA state: invalid");
      vi.spyOn(Date, "now").mockReturnValue(issued.invitation.expiresAt);
      expect(() => decodeJoinCode(code)).toThrow("HA state: invalid");
    } finally { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); }
  });
});
