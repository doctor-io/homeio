import { describe, expect, it } from "vitest";
import { PrivatePathSelector } from "../private-path-selector";

const lan = { id: "lan", kind: "lan", endpoint: { host: "192.168.10.2", port: 9443 } };
const tail = { id: "tail", kind: "tailscale", endpoint: { host: "100.100.10.2", port: 9443 } };

describe("on-demand private peer paths", () => {
  it("prefers LAN, falls back on a transport failure and retries LAN only after cooldown", async () => {
    let now = 10;
    const selector = new PrivatePathSelector([tail, lan], () => now);
    const calls: string[] = [];
    let lanAvailable = false;
    const probe = async (path: { id: string }) => {
      calls.push(path.id);
      return path.id === "lan" && !lanAvailable ? "unreachable" as const : "reachable" as const;
    };
    const signal = new AbortController().signal;
    expect((await selector.choose(probe, signal)).id).toBe("tail");
    expect(calls).toEqual(["lan", "tail"]);
    calls.length = 0;
    expect((await selector.choose(probe, signal)).id).toBe("tail");
    expect(calls).toEqual(["tail"]);
    now += 1001;
    lanAvailable = true;
    expect((await selector.choose(probe, signal)).id).toBe("lan");
  });

  it("never hides identity or scope mismatch via fallback and rejects public/duplicate endpoints", async () => {
    const selector = new PrivatePathSelector([lan, tail]);
    const calls: string[] = [];
    await expect(selector.choose(async path => { calls.push(path.id); return "identity-mismatch"; }, new AbortController().signal)).rejects.toMatchObject({ code: "conflict" });
    expect(calls).toEqual(["lan"]);
    expect(() => new PrivatePathSelector([lan, { ...tail, endpoint: lan.endpoint }])).toThrow("HA state: invalid");
    expect(() => new PrivatePathSelector([{ ...lan, endpoint: { host: "8.8.8.8", port: 9443 } }])).toThrow("HA state: invalid");
  });

  it("does not run two concurrent selectors or continue after cancellation", async () => {
    const selector = new PrivatePathSelector([lan, tail]);
    const controller = new AbortController();
    const running = selector.choose((_path, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }), controller.signal);
    await expect(selector.choose(async () => "reachable", new AbortController().signal)).rejects.toMatchObject({ code: "busy" });
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    expect((await selector.choose(async () => "reachable", new AbortController().signal)).id).toBe("lan");
  });
});
