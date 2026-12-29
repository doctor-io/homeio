import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { connect, createServer, type TLSSocket, type ConnectionOptions } from "node:tls";
import { describe, expect, it } from "vitest";
import { inspectPeerCertificate, NodeIdentityStore, type PeerCertificate } from "../node-identity";
import { authenticatedPeer, peerClientOptions, peerServerOptions } from "../peer-tls";

describe("native operational peer TLS", () => {
  it("requires a trusted certificate, validates the server identity, and denies revoked peers even on an open connection", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-mtls-"));
    const sockets = new Set<TLSSocket>();
    try {
      const primary = await new NodeIdentityStore(join(root, "primary")).initialize(randomUUID());
      const standby = await new NodeIdentityStore(join(root, "standby")).initialize(randomUUID());
      const stranger = await new NodeIdentityStore(join(root, "stranger")).initialize(randomUUID());
      const primaryCert = inspectPeerCertificate(primary.certificate, primary.nodeId);
      const standbyCert = inspectPeerCertificate(standby.certificate, standby.nodeId);
      const strangerCert = inspectPeerCertificate(stranger.certificate, stranger.nodeId);
      let trusted: PeerCertificate[] = [standbyCert];
      let authorizedRequests = 0;
      const server = createServer(peerServerOptions(primary, trusted), socket => {
        sockets.add(socket);
        socket.on("error", () => {});
        socket.on("close", () => sockets.delete(socket));
        socket.on("data", () => {
          try {
            authenticatedPeer(socket, trusted);
            authorizedRequests++;
            socket.write("allowed");
          } catch {
            socket.end("denied");
          }
        });
      });
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", resolve);
        });
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing test listener");
        const port = address.port;
        const request = (options: ConnectionOptions): Promise<string> => new Promise(resolve => {
          const client = connect({ ...options, port, host: "127.0.0.1" }, () => client.write("request"));
          sockets.add(client);
          client.setTimeout(2000, () => client.destroy(new Error("test timeout")));
          client.once("data", chunk => { resolve(chunk.toString()); client.destroy(); });
          client.once("error", () => resolve("rejected"));
          client.once("close", () => { sockets.delete(client); resolve("rejected"); });
        });
        const good = peerClientOptions(standby, primaryCert);
        expect(await request(good)).toBe("allowed");
        expect(await request(peerClientOptions(stranger, primaryCert))).toBe("rejected");
        expect(await request({ ...good, key: undefined, cert: undefined })).toBe("rejected");
        expect(await request({ ...good, minVersion: "TLSv1.2", maxVersion: "TLSv1.2" })).toBe("rejected");
        expect(await request({ ...good, servername: "wrong.homeio.invalid" })).toBe("rejected");
        expect(await request(peerClientOptions(standby, strangerCert))).toBe("rejected");
        expect(() => peerClientOptions(standby, { ...primaryCert, pin: "0".repeat(64) })).toThrow("HA state: conflict");
        expect(() => peerServerOptions(primary, [])).toThrow("HA state: conflict");
        expect(() => peerServerOptions(primary, [standbyCert, standbyCert])).toThrow("HA state: conflict");

        // Same connection, two operations: revoke between them without
        // depending on the TLS context refresh or closing the first socket.
        const responses = await new Promise<string[]>((resolve, reject) => {
          const client = connect({ ...good, port, host: "127.0.0.1" }, () => client.write("first"));
          sockets.add(client);
          client.setTimeout(2000, () => client.destroy(new Error("test timeout")));
          const seen: string[] = [];
          client.on("data", chunk => {
            seen.push(chunk.toString());
            if (seen.length === 1) { trusted = []; client.write("second"); }
            else { resolve(seen); client.destroy(); }
          });
          client.once("error", reject);
          client.once("close", () => { sockets.delete(client); if (seen.length !== 2) reject(new Error("Incomplete responses")); });
        });
        expect(responses).toEqual(["allowed", "denied"]);
        expect(authorizedRequests).toBe(2);
        expect(await request(good)).toBe("denied");
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
