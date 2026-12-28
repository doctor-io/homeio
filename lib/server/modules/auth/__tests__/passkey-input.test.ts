import { describe, expect, it } from "vitest";
import { parsePasskeyOrigin } from "@/lib/shared/contracts/passkeys";
import { isPasskeyJsonRequest, readAuthJson, sanitizePasskeys } from "../passkey-input";

describe("passkey request bounds and credential metadata", () => {
  it.each(["http://example.test", "https://example.test/", "https://example.test/path", "https://127.0.0.1", "https://[::1]", "https://localhost", "https://example.test:443", "https://user@example.test", "https://example.test."])("rejects noncanonical or insecure origin %s", origin => {
    expect(parsePasskeyOrigin(origin)).toBeNull();
  });
  it("allows the canonical HTTPS origin on a non-default port", () => {
    expect(parsePasskeyOrigin("https://homeio.example.test:8443")).toEqual({ origin: "https://homeio.example.test:8443", rpID: "homeio.example.test" });
  });
  it("requires same-origin JSON browser requests", () => {
    const request = (site: string, type: string) => new Request("https://homeio.example.test", { method: "POST", headers: { "sec-fetch-site": site, "content-type": type }, body: "{}" });
    expect(isPasskeyJsonRequest(request("same-origin", "application/json; charset=utf-8"))).toBe(true);
    expect(isPasskeyJsonRequest(request("same-site", "application/json"))).toBe(false);
    expect(isPasskeyJsonRequest(request("cross-site", "application/json"))).toBe(false);
    expect(isPasskeyJsonRequest(request("same-origin", "text/plain"))).toBe(false);
  });
  it("bounds body bytes regardless of the claimed Content-Length", async () => {
    const request = (body: string) => new Request("https://homeio.example.test", {method: "POST", body, headers: {"content-length": "2"}});
    expect(await readAuthJson(request('{"a":1}'))).toEqual({a:1});
    await expect(readAuthJson(request(JSON.stringify({ a: "x".repeat(65536) })))).rejects.toThrow();
    await expect(readAuthJson(request("{"))).rejects.toThrow();
  });
  it("filters invalid, duplicate and oversized imported credentials", () => {
    const key = {id:"key", publicKey:"public-key", label:"Device", origin:"https://homeio.example.test", counter:1, userHandle:"handle", createdAt:"2026-01-01T00:00:00.000Z", deviceType:"singleDevice", backedUp:false};
    expect(sanitizePasskeys([key, key, {...key,id:"other",origin:"http://homeio.example.test"}, {...key,id:"extra",counter:-1}])).toEqual([key]);
    expect(sanitizePasskeys(Array.from({length:11},()=>key))).toEqual([]);
  });
});
