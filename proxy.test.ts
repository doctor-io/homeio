import {
  proxy,
  resetAuthStatusCacheForTests,
  verifySessionTokenInMiddleware,
} from "@/proxy";
import { NextRequest } from "next/server";
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

function createToken(
  sessionId: string,
  expiresAtEpochSeconds: number,
  secret: string,
) {
  const payload = `${sessionId}.${expiresAtEpochSeconds}`;
  const signature = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${signature}`;
}

describe("middleware auth guard", () => {
  const secret = "test-session-secret-123456";

  beforeEach(() => {
    vi.restoreAllMocks();
    resetAuthStatusCacheForTests();
  });

  it.each(["/manifest.webmanifest", "/icon-192.png", "/icon.png", "/apple-touch-icon.png"])(
    "allows the public installation asset %s without a session",
    async (path) => {
      const fetchSpy = vi.spyOn(global, "fetch");
      const response = await proxy(new NextRequest(`http://localhost${path}`));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  describe("changes asked by a page from another address", () => {
    const send = async (headers: Record<string, string>, { path = "/api/v1/system/power/reboot", method = "POST" } = {}) => {
      process.env.AUTH_SESSION_SECRET = secret;
      vi.spyOn(global, "fetch").mockImplementation(async () => Response.json({ data: { hasUsers: true } }));
      const cookie = `homeio_session=${createToken("session-1", Math.floor(Date.now() / 1000) + 3600, secret)}`;
      const response = await proxy(new NextRequest(`http://localhost${path}`, { method, headers: { cookie, ...headers } }));
      return response.status;
    };

    it.each([
      ["another port, plain HTTP", { host: "192.168.1.10", origin: "http://192.168.1.10:8096" }],
      ["another port when Homeio has one too", { host: "192.168.1.10:8080", origin: "http://192.168.1.10:8096" }],
      ["a sandboxed frame", { host: "192.168.1.10", origin: "null" }],
      ["a sibling subdomain over HTTPS", { host: "home.example.com", origin: "https://app.example.com", "sec-fetch-site": "same-site" }],
      ["localhost, other port", { host: "localhost:3000", origin: "http://localhost:8096", "sec-fetch-site": "same-site" }],
    ])("refuses %s", async (_name, headers) => {
      expect(await send(headers)).toBe(403);
    });

    it("refuses paths that look like files or are encoded", async () => {
      const attack = { host: "192.168.1.10", origin: "http://192.168.1.10:8096" };
      expect(await send(attack, { path: "/api/v1/network/domains/example.com", method: "DELETE" })).toBe(403);
      expect(await send(attack, { path: "/%61pi/v1/system/power/reboot" })).toBe(403);
    });

    it.each([
      ["Homeio on port 80", { host: "192.168.1.10", origin: "http://192.168.1.10" }],
      ["Homeio on another port", { host: "homeio.local:8080", origin: "http://homeio.local:8080" }],
      ["an HTTPS proxy that rewrites Host", { host: "127.0.0.1:12026", origin: "https://home.example.com", "sec-fetch-site": "same-origin" }],
      ["an HTTP proxy that forwards the host", { host: "10.0.0.2:12026", "x-forwarded-host": "home.lan", origin: "http://home.lan" }],
      ["the mobile app or curl", { host: "192.168.1.10" }],
    ])("lets %s through", async (_name, headers) => {
      expect(await send(headers)).toBe(200);
    });

    it("leaves reading and the public routes alone", async () => {
      const other = { host: "192.168.1.10", origin: "http://192.168.1.10:8096" };
      expect(await send(other, { method: "GET" })).toBe(200);
      expect(await send(other, { path: "/api/mcp" })).toBe(200);
    });
  });

  it("verifies a valid token", async () => {
    const token = createToken(
      "session-1",
      Math.floor(Date.now() / 1000) + 3600,
      secret,
    );

    await expect(verifySessionTokenInMiddleware(token, secret)).resolves.toBe(
      true,
    );
  });

  it("lets a portable paired-computer cookie reach the handler / live check", async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    const haToken = `ha1.11111111-1111-4111-8111-111111111111.${Math.floor(Date.now() / 1000) + 3600}.22222222-2222-4222-8222-222222222222.${"A".repeat(86)}`;
    const cookie = `homeio_session_ha_primary=${haToken}`;
    // API: handler verifies signature + session row.
    const api = await proxy(new NextRequest("http://localhost/api/v1/system/status", {
      headers: { cookie },
    }));
    expect(api.status).toBe(200);
    // Page: live check against /api/auth/me decides.
    vi.spyOn(global, "fetch").mockImplementation(async (input) =>
      String(input).includes("/api/auth/me")
        ? Response.json({ data: { id: "u" } })
        : Response.json({ data: { hasUsers: true } }));
    const page = await proxy(new NextRequest("http://localhost/", {
      headers: { cookie },
    }));
    expect(page.status).toBe(200);
    // Dead portable cookie still goes to login.
    vi.restoreAllMocks();
    resetAuthStatusCacheForTests();
    vi.spyOn(global, "fetch").mockImplementation(async (input) =>
      String(input).includes("/api/auth/me")
        ? Response.json({ error: "Unauthorized" }, { status: 401 })
        : Response.json({ data: { hasUsers: true } }));
    const dead = await proxy(new NextRequest("http://localhost/", {
      headers: { cookie },
    }));
    expect(dead.status).toBe(307);
    expect(dead.headers.get("location")).toContain("/login");
  });

  it("redirects unauthenticated users to login", async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { hasUsers: true } }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
        },
      }),
    );

    const request = new NextRequest("http://localhost/");
    const response = await proxy(request);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/login");
  });

  it("redirects unauthenticated users to register when no users exist", async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { hasUsers: false } }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
        },
      }),
    );

    const request = new NextRequest("http://localhost/");
    const response = await proxy(request);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/register");
  });

  it("allows authenticated users to root path", async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { hasUsers: true } }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
        },
      }),
    );

    const token = createToken(
      "session-1",
      Math.floor(Date.now() / 1000) + 3600,
      secret,
    );

    const request = new NextRequest("http://localhost/", {
      headers: {
        cookie: `homeio_session=${token}`,
      },
    });

    const response = await proxy(request);

    expect(response.status).toBe(200);
  });

  it("redirects stale authenticated users to register when no users exist", async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    vi.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: { hasUsers: false } }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
        },
      }),
    );

    const token = createToken(
      "session-1",
      Math.floor(Date.now() / 1000) + 3600,
      secret,
    );

    const request = new NextRequest("http://localhost/", {
      headers: {
        cookie: `homeio_session=${token}`,
      },
    });

    const response = await proxy(request);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/register");
    expect(response.cookies.get("homeio_session")?.value).toBe("");
  });

  it("keeps the session registration just made while \"no users\" is still cached", async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    const answer = (hasUsers: boolean) =>
      new Response(JSON.stringify({ data: { hasUsers } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    const fetchMock = vi
      .spyOn(global, "fetch")
      .mockResolvedValueOnce(answer(false))
      .mockResolvedValueOnce(answer(true));

    // The wizard loaded /register on an empty server, which cached "none".
    await proxy(new NextRequest("http://localhost/register"));

    // Seconds later the account exists and the wizard saves its first step.
    const token = createToken("session-1", Math.floor(Date.now() / 1000) + 3600, secret);
    const response = await proxy(
      new NextRequest("http://localhost/api/v1/setup/step", {
        method: "POST",
        headers: { cookie: `homeio_session=${token}` },
      }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(response.status).toBe(200);
    expect(response.cookies.get("homeio_session")).toBeUndefined();
  });

  it("allows recovery route access without redirecting authenticated users", async () => {
    process.env.AUTH_SESSION_SECRET = secret;

    const token = createToken(
      "session-1",
      Math.floor(Date.now() / 1000) + 3600,
      secret,
    );

    const request = new NextRequest("http://localhost/updating", {
      headers: {
        cookie: `homeio_session=${token}`,
      },
    });

    const response = await proxy(request);

    expect(response.status).toBe(200);
  });

  it("returns auth entry hint for unauthenticated /api/auth/me when users exist", async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { hasUsers: true } }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
        },
      }),
    );

    const request = new NextRequest("http://localhost/api/auth/me");
    const response = await proxy(request);

    expect(response.status).toBe(401);
    expect(response.headers.get("x-auth-entry")).toBe("/login");
  });

  it("returns auth entry hint for unauthenticated /api/auth/me when no users exist", async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { hasUsers: false } }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
        },
      }),
    );

    const request = new NextRequest("http://localhost/api/auth/me");
    const response = await proxy(request);

    expect(response.status).toBe(401);
    expect(response.headers.get("x-auth-entry")).toBe("/register");
  });

  it("shares one auth status lookup between visitors arriving together", async () => {
    const fetchMock = vi.spyOn(global, "fetch").mockImplementation(
      async () =>
        new Response(JSON.stringify({ data: { hasUsers: true } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );

    await Promise.all(Array.from({ length: 5 }, () => proxy(new NextRequest("http://localhost/"))));

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("remembers that accounts exist for a minute, but that none exist only briefly", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const answer = (hasUsers: boolean) =>
      new Response(JSON.stringify({ data: { hasUsers } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    const fetchMock = vi
      .spyOn(global, "fetch")
      .mockResolvedValueOnce(answer(false))
      .mockResolvedValueOnce(answer(true))
      .mockResolvedValueOnce(answer(true));

    await proxy(new NextRequest("http://localhost/"));
    // The first account may be registered any moment: "none" is re-checked soon.
    now.mockReturnValue(1_000_000 + 5_000);
    await proxy(new NextRequest("http://localhost/"));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    now.mockReturnValue(1_000_000 + 5_000 + 59_000);
    await proxy(new NextRequest("http://localhost/"));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    now.mockReturnValue(1_000_000 + 5_000 + 60_000);
    await proxy(new NextRequest("http://localhost/"));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("sends you to login, not register, when the auth status lookup fails", async () => {
    // This used to answer /register. Not knowing whether accounts exist is not
    // the same as knowing there are none, and treating it as "fresh install"
    // offers a running machine up for registration and throws away the session
    // of anyone signed in. One redirect to /login is the cheaper wrong answer.
    process.env.AUTH_SESSION_SECRET = secret;
    vi.spyOn(global, "fetch").mockRejectedValueOnce(new Error("network failure"));

    const request = new NextRequest("http://localhost/");
    const response = await proxy(request);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/login");
    expect(response.headers.get("location")).not.toContain("/register");
  });

  it("forbids a shared cache from keeping any answer it gives", async () => {
    // A tunnel or CDN in front that caches redirects serves one visitor's
    // answer to everybody: an install that was briefly empty answers
    // 307 -> /register, and once that is cached every later visitor is sent to
    // registration however many accounts exist. Incognito and a second device
    // do not help, because the cache sits upstream of both.
    process.env.AUTH_SESSION_SECRET = secret;
    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { hasUsers: true } }), {
        headers: { "Content-Type": "application/json" },
      }),
    );

    const response = await proxy(new NextRequest("http://localhost/"));

    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("leaves immutable assets cacheable", async () => {
    process.env.AUTH_SESSION_SECRET = secret;

    const response = await proxy(
      new NextRequest("http://localhost/_next/static/chunks/main.js"),
    );

    expect(response.headers.get("Cache-Control")).toBeNull();
  });

  it("allows unauthenticated calls to the TOTP login route through", async () => {
    // Second leg of TOTP login: the caller has no session cookie yet, only a
    // short-lived partial-auth token. The proxy must NOT short-circuit with
    // a 401 — the route handler validates the token itself.
    process.env.AUTH_SESSION_SECRET = secret;

    const request = new NextRequest(
      "http://localhost/api/v1/auth/login/totp",
      { method: "POST" },
    );
    const response = await proxy(request);

    expect(response.status).toBe(200);
  });

  it("shows the login page and drops the cookie when its session is gone", async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    vi.spyOn(global, "fetch").mockImplementation(async (input) =>
      String(input).endsWith("/api/auth/me")
        ? new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 })
        : new Response(JSON.stringify({ data: { hasUsers: true } }), { status: 200 }),
    );
    const token = createToken("deleted-session", Math.floor(Date.now() / 1000) + 3600, secret);

    const response = await proxy(
      new NextRequest("http://localhost/login?next=%2F", {
        headers: { cookie: `homeio_session=${token}` },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.cookies.get("homeio_session")?.value).toBe("");
  });

  it("still sends a live session from the login page to the desktop", async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    vi.spyOn(global, "fetch").mockImplementation(async (input) =>
      String(input).endsWith("/api/auth/me")
        ? new Response(JSON.stringify({ data: { id: "u1" } }), { status: 200 })
        : new Response(JSON.stringify({ data: { hasUsers: true } }), { status: 200 }),
    );
    const token = createToken("session-1", Math.floor(Date.now() / 1000) + 3600, secret);

    const response = await proxy(
      new NextRequest("http://localhost/login", {
        headers: { cookie: `homeio_session=${token}` },
      }),
    );

    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe("/");
  });
});

describe("shared caching", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetAuthStatusCacheForTests();
    process.env.AUTH_SESSION_SECRET = "test-session-secret-123456";
  });

  function answerHasUsers() {
    vi.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: { hasUsers: true } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }

  it("forbids a proxy from storing a page", async () => {
    // A CDN told to cache everything served a six-day-old shell to every
    // visitor, referencing script hashes the next update had replaced. Homeio
    // ships an updater, so it cannot leave this to a proxy's defaults.
    answerHasUsers();

    const response = await proxy(new NextRequest("http://localhost/"));

    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("forbids it on the login page and on the pairing landing too", async () => {
    answerHasUsers();

    for (const path of ["/login", "/pair?code=abc"]) {
      const response = await proxy(new NextRequest(`http://localhost${path}`));
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    }
  });

  it("leaves static files cacheable, which is what a CDN is for", async () => {
    // They carry no session and change name when they change content.
    for (const path of ["/images/wallpaper.jpg", "/icon.svg", "/_next/chunk.js"]) {
      const response = await proxy(new NextRequest(`http://localhost${path}`));
      expect(response.headers.get("Cache-Control")).not.toBe("private, no-store");
    }
  });

  it("lets the browser keep thumbnails, and nothing else about those files", async () => {
    const secret = "test-session-secret-123456";
    process.env.AUTH_SESSION_SECRET = secret;
    const asset = "http://localhost/api/v1/files/asset?path=Media%2Fa.jpg";
    const ask = async (url: string, signedIn: boolean) => {
      answerHasUsers();
      const token = createToken("session-1", Math.floor(Date.now() / 1000) + 3600, secret);
      const response = await proxy(new NextRequest(url, signedIn ? { headers: { cookie: `homeio_session=${token}` } } : undefined));
      return response.headers.get("Cache-Control");
    };

    expect(await ask(`${asset}&thumb=1`, true)).toBeNull();
    expect(await ask(asset, true)).toBe("private, no-store");
    // Photos: thumbnails and faces, not the list.
    const photos = "http://localhost/api/v1/photos";
    const id = "0b9f3c1e-5a47-4d0c-9b1e-2f6a7c8d9e01";
    expect(await ask(`${photos}/${id}/thumb?v=1`, true)).toBeNull();
    expect(await ask(`${photos}/faces/${id}/thumb`, true)).toBeNull();
    expect(await ask(photos, true)).toBe("private, no-store");
    expect(await ask(`${photos}/${id}/thumb`, false)).toBe("private, no-store");
    // Refused here, so never cached: the answer must change after signing in.
    expect(await ask(`${asset}&thumb=1`, false)).toBe("private, no-store");
  });
});

describe("self lookups behind an HTTPS proxy", () => {
  it("asks itself over plain HTTP, even when the request says https", async () => {
    resetAuthStatusCacheForTests();
    const fetchSpy = vi.spyOn(global, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ data: { hasUsers: true } }), { status: 200 }),
    );

    await proxy(new NextRequest("https://0.0.0.0:3000/login"));

    expect(fetchSpy).toHaveBeenCalled();
    for (const [input] of fetchSpy.mock.calls) {
      expect(new URL(String(input)).protocol).toBe("http:");
    }
    fetchSpy.mockRestore();
  });
});
