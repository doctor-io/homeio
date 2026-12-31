import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { NodeIdentityStore } from "../node-identity";
import {
  HaSetupRejectedError, sendHaSetupMessage, startHaSetupListener,
} from "../setup-transport";

describe("HA setup channel (pinned mTLS, pre-admission)", () => {
  it("serves only the pinned primary for the exact invitation", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-setup-"));
    const primary = await new NodeIdentityStore(join(root, "primary")).initialize(randomUUID());
    const standby = await new NodeIdentityStore(join(root, "standby")).initialize(randomUUID());
    const stranger = await new NodeIdentityStore(join(root, "stranger")).initialize(randomUUID());
    const invitationId = randomUUID();
    const seen: string[] = [];
    const listener = await startHaSetupListener({
      endpoint: { host: "127.0.0.1", port: 47951 },
      local: standby,
      peerNodeId: primary.nodeId,
      peerCertificate: primary.certificate,
      invitationId,
      handler: async (message) => {
        seen.push(message.kind);
        return { echo: message.kind };
      },
    });
    try {
      const send = (local: typeof primary, invite = invitationId) =>
        sendHaSetupMessage({
          endpoint: { host: "127.0.0.1", port: 47951 },
          local,
          peerNodeId: standby.nodeId,
          peerCertificate: standby.certificate,
          invitationId: invite,
          kind: "prepare",
          payload: { primaryEndpoint: { host: "127.0.0.1", port: 47931 } },
        });
      await expect(send(primary)).resolves.toEqual({ echo: "prepare" });
      await expect(send(stranger)).rejects.toThrow();
      await expect(send(primary, randomUUID()))
        .rejects.toMatchObject({ name: "HaSetupRejectedError", reason: "invitation-mismatch" });
      expect(seen).toEqual(["prepare"]);
    } finally {
      await listener.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports consent-required when the standby has not granted automated setup", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-setup-consent-"));
    const primary = await new NodeIdentityStore(join(root, "primary")).initialize(randomUUID());
    const standby = await new NodeIdentityStore(join(root, "standby")).initialize(randomUUID());
    const invitationId = randomUUID();
    // Simulates the service handler re-checking the durable consent flag:
    // without the standby admin's grant, prepare is refused with a reason.
    let consented = false;
    const listener = await startHaSetupListener({
      endpoint: { host: "127.0.0.1", port: 47952 },
      local: standby,
      peerNodeId: primary.nodeId,
      peerCertificate: primary.certificate,
      invitationId,
      handler: async () => {
        if (!consented) throw new HaSetupRejectedError("consent-required");
        return { prepared: true };
      },
    });
    try {
      const send = (port = 47952) => sendHaSetupMessage({
        endpoint: { host: "127.0.0.1", port },
        local: primary,
        peerNodeId: standby.nodeId,
        peerCertificate: standby.certificate,
        invitationId,
        kind: "prepare",
        payload: { primaryEndpoint: { host: "127.0.0.1", port: 47931 } },
      });
      await expect(send()).rejects.toMatchObject({
        name: "HaSetupRejectedError", reason: "consent-required",
      });
      consented = true;
      await expect(send()).resolves.toEqual({ prepared: true });
      // Nothing listening (standby never granted / listener not started):
      // reported as unreachable, never as consent.
      await expect(send(47953)).rejects.toMatchObject({
        name: "HaSetupRejectedError", reason: "unreachable",
      });
    } finally {
      await listener.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
