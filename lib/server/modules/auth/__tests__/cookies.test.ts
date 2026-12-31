import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getExpiredSessionCookieOptions,
  getSessionCookieOptions,
} from "@/lib/server/modules/auth/cookies";

function makeRequest(url: string, forwardedProto?: string): Request {
  const headers: HeadersInit = {};
  if (forwardedProto) headers["x-forwarded-proto"] = forwardedProto;
  return new Request(url, { headers });
}

describe("auth cookies", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("defaults to the historical cookie name and scopes per instance when configured", async () => {
    const { getAuthCookieName } = await import("@/lib/server/modules/auth/cookies");
    expect(getAuthCookieName()).toBe("homeio_session");
    vi.resetModules();
    vi.stubEnv("HOMEIO_SESSION_COOKIE_NAME", "homeio_session_primary");
    const primary = await import("@/lib/server/modules/auth/cookies");
    expect(primary.getAuthCookieName()).toBe("homeio_session_primary");
    expect(primary.getHaSessionCookieName()).toBe("homeio_session_ha_primary");
    expect(primary.haSessionTokensFromHeader(
      "homeio_session_ha_standby=peer-token; homeio_session=local; other=x",
    )).toEqual(["peer-token"]);
    vi.resetModules();
    vi.stubEnv("HOMEIO_SESSION_COOKIE_NAME", "homeio_session_standby");
    const standby = await import("@/lib/server/modules/auth/cookies");
    expect(standby.getAuthCookieName()).toBe("homeio_session_standby");
    // Distinct names coexist in one browser jar (cookies ignore ports).
    const jar = new Map<string, string>();
    jar.set(primary.getAuthCookieName(), "primary-token");
    jar.set(standby.getAuthCookieName(), "standby-token");
    expect(jar.get("homeio_session_primary")).toBe("primary-token");
    expect(jar.get("homeio_session_standby")).toBe("standby-token");
  });

  it("uses secure=false for plain http requests", () => {
    const request = makeRequest("http://192.168.1.67/api/auth/login");
    expect(getSessionCookieOptions(new Date(Date.now() + 1_000), request).secure).toBe(false);
    expect(getExpiredSessionCookieOptions(request).secure).toBe(false);
  });

  it("uses secure=true for https requests", () => {
    const request = makeRequest("https://homeio.example.com/api/auth/login");
    expect(getSessionCookieOptions(new Date(Date.now() + 1_000), request).secure).toBe(true);
    expect(getExpiredSessionCookieOptions(request).secure).toBe(true);
  });

  it("uses x-forwarded-proto=https even when request URL is http (behind proxy)", () => {
    const request = makeRequest("http://127.0.0.1:12026/api/auth/login", "https");
    expect(getSessionCookieOptions(new Date(Date.now() + 1_000), request).secure).toBe(true);
    expect(getExpiredSessionCookieOptions(request).secure).toBe(true);
  });

  it("uses x-forwarded-proto=http to override https URL", () => {
    const request = makeRequest("https://example.com/api/auth/login", "http");
    expect(getSessionCookieOptions(new Date(Date.now() + 1_000), request).secure).toBe(false);
    expect(getExpiredSessionCookieOptions(request).secure).toBe(false);
  });
});
