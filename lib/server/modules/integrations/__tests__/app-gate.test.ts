import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  stacks: [] as Array<Record<string, unknown>>,
  authenticateSession: vi.fn(),
  loginUser: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/modules/integrations/cloudflare-tunnel-config", () => ({
  getCloudflareTunnelConfig: async () => ({ enabled: true, domain: "example.com" }),
}));
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({ listInstalledStacksFromDb: async () => mocks.stacks }));
vi.mock("@/lib/server/modules/auth/devices", () => ({ recordSignIn: async () => undefined }));
vi.mock("@/lib/server/modules/auth/totp-service", () => ({ completeTotpLogin: vi.fn(), TotpServiceError: class extends Error {} }));
vi.mock("@/lib/server/modules/auth/service", () => ({
  AuthError: class extends Error {
    constructor(message: string, readonly statusCode: number) {
      super(message);
    }
  },
  authenticateSession: mocks.authenticateSession,
  loginUser: mocks.loginUser,
  logoutSession: async () => undefined,
}));

vi.mock("@/lib/server/modules/remote-access/service", () => ({
  remoteGateHosts: async (access: string) => new Map([access === "anyone" ? ["ha.me.homeio.me", "open"] : ["vault.me.homeio.me", "vault"]]),
}));
vi.mock("@/lib/server/modules/vpn/service", () => ({ vpnGateHosts: async () => new Map([["open.home.arpa", "open"]]) }));

import { clearAppGateCache, handleAppGateRequest, handleAppGateUpgrade, rawRequestHead } from "@/lib/server/modules/integrations/app-gate";

let upstream: Server;
let homeio: Server;
let homeioPort = 0;
const seen: IncomingHttpHeaders[] = [];

function call(path: string, init: { host: string; method?: string; headers?: Record<string, string>; body?: string }) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = request(
      { port: homeioPort, path, method: init.method ?? "GET", headers: { host: init.host, ...init.headers } },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });
}

beforeAll(async () => {
  upstream = createServer((req, res) => {
    seen.push(req.headers);
    res.end(`app saw ${req.url}`);
  });
  upstream.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"));
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  homeio = createServer(async (req, res) => {
    if (await handleAppGateRequest(req, res, "127.0.0.1")) return;
    res.end("homeio");
  });
  homeio.on("upgrade", (req, socket, head) => handleAppGateUpgrade(req, socket, head, "127.0.0.1"));
  await new Promise<void>((resolve) => homeio.listen(0, "127.0.0.1", resolve));
  homeioPort = (homeio.address() as AddressInfo).port;
});

afterAll(() => {
  upstream.close();
  homeio.close();
});

beforeEach(() => {
  const port = (upstream.address() as AddressInfo).port;
  mocks.stacks = [
    { appId: "vault", displayName: "Vaultwarden", status: "installed", tunnelSubdomain: "vault", webUiPort: port, publicAccess: "signed-in", publicRateLimit: null },
    { appId: "kuma", displayName: "Uptime Kuma", status: "installed", tunnelSubdomain: "kuma", webUiPort: port, publicAccess: "anyone", publicRateLimit: 2 },
    { appId: "open", displayName: "Open", status: "installed", tunnelSubdomain: "open", webUiPort: port, publicAccess: "anyone", publicRateLimit: null },
  ];
  mocks.authenticateSession.mockReset().mockImplementation(async (token: string | null) => (token === "good" ? { userId: "u" } : null));
  mocks.loginUser.mockReset();
  seen.length = 0;
  clearAppGateCache();
});

describe("app gate", () => {
  it("lets a phone app reach a remote app opened to anyone, and only that one", async () => {
    const open = await call("/api/", { host: "ha.me.homeio.me" });
    expect([open.status, open.body]).toEqual([200, "app saw /api/"]);
    expect((await call("/api/", { host: "vault.me.homeio.me" })).status).toBe(401);
  });

  it("passes WebSockets on under the same rule", async () => {
    const upgrade = (host: string, cookie = "") =>
      new Promise<number>((resolve, reject) => {
        const req = request({ port: homeioPort, path: "/api/websocket", headers: { host, cookie, connection: "Upgrade", upgrade: "websocket" } });
        req.on("upgrade", (res, socket) => (socket.destroy(), resolve(res.statusCode ?? 0)));
        req.on("response", (res) => (res.resume(), resolve(res.statusCode ?? 0)));
        req.on("error", reject);
        req.end();
      });
    await call("/", { host: "ha.me.homeio.me" }); // the page that opens the socket loads the gates
    expect(await upgrade("ha.me.homeio.me")).toBe(101);
    expect(await upgrade("vault.me.homeio.me")).toBe(401);
    expect(await upgrade("vault.me.homeio.me", "homeio_gate=good")).toBe(101);
  });

  it("leaves Homeio's own host and ungated apps alone", async () => {
    expect((await call("/", { host: "homeio.example.com" })).body).toBe("homeio");
    expect((await call("/", { host: "open.example.com" })).body).toBe("homeio");
  });

  it("opens a VPN name to a device at home or on the VPN, never to a visitor from the internet", async () => {
    const from = (ip: string) => call("/", { host: "open.home.arpa", headers: { "x-homeio-client-ip": ip } });
    expect((await from("10.8.0.2")).body).toBe("app saw /");
    expect((await from("8.8.8.8")).body).toBe("homeio");
    expect((await from("unknown")).body).toBe("homeio");
  });

  it("sends a visitor without a session to the sign-in page", async () => {
    const res = await call("/admin?tab=1", { host: "vault.example.com", headers: { accept: "text/html" } });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe("/.homeio/sign-in?next=%2Fadmin%3Ftab%3D1");
    expect((await call("/api/sync", { host: "vault.example.com" })).status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  it("passes a signed-in visitor through without Homeio's cookie", async () => {
    const res = await call("/admin", { host: "vault.example.com", headers: { cookie: "theme=dark; homeio_gate=good" } });
    expect(res.body).toBe("app saw /admin");
    expect(seen[0]!.cookie).toBe("theme=dark");
    expect(seen[0]!.host).toBe("vault.example.com");
  });

  it("tells the app the resolved address, not the one the visitor claims", async () => {
    await call("/", {
      host: "vault.example.com",
      headers: {
        cookie: "homeio_gate=good",
        "x-forwarded-for": "6.6.6.6",
        "x-real-ip": "6.6.6.6",
        "x-homeio-client-ip": "203.0.113.7",
      },
    });
    expect(seen[0]!["x-forwarded-for"]).toBe("203.0.113.7");
    expect(seen[0]!["x-real-ip"]).toBe("203.0.113.7");
  });

  it("tells a websocket app the resolved address too", () => {
    const head = rawRequestHead({
      method: "GET",
      url: "/ws",
      rawHeaders: ["Host", "vault.example.com", "X-Forwarded-For", "6.6.6.6", "x-real-ip", "6.6.6.6", "Cookie", "homeio_gate=good"],
      headers: { "x-homeio-client-ip": "203.0.113.7" },
    } as unknown as Parameters<typeof rawRequestHead>[0]);
    expect(head).toBe("GET /ws HTTP/1.1\r\nHost: vault.example.com\r\nX-Forwarded-For: 203.0.113.7\r\nX-Real-IP: 203.0.113.7\r\n\r\n");
  });

  it("signs in and only redirects back to this address", async () => {
    mocks.loginUser.mockResolvedValue({ kind: "session", token: "good", expiresAt: new Date(Date.now() + 60_000), user: { username: "ahmed" } });
    const res = await call("/.homeio/sign-in", {
      host: "vault.example.com",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-proto": "https" },
      body: "username=ahmed&password=pw&next=%2F%2Fevil.example",
    });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe("/");
    expect(String(res.headers["set-cookie"])).toMatch(/^homeio_gate=good; Path=\/; HttpOnly; SameSite=Lax; .*; Secure$/);
  });

  it("refuses requests over the rate limit", async () => {
    const headers = { "x-homeio-client-ip": "203.0.113.9" };
    expect((await call("/", { host: "kuma.example.com", headers })).status).toBe(200);
    expect((await call("/", { host: "kuma.example.com", headers })).status).toBe(200);
    expect((await call("/", { host: "kuma.example.com", headers })).status).toBe(429);
    expect((await call("/", { host: "kuma.example.com", headers: { "x-homeio-client-ip": "203.0.113.10" } })).status).toBe(200);
  });
});
