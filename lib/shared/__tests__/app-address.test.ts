import { describe, expect, it } from "vitest";
import { autoAppUrl } from "@/lib/shared/app-address";

const at = (protocol: string, hostname: string) => ({ protocol, hostname });

describe("autoAppUrl", () => {
  it("opens the app's homeio.me address through Remote access, not host:port", () => {
    expect(autoAppUrl("uptime-kuma", 3004, at("https:", "homeai.homeio.me"))).toBe("https://uptime-kuma.homeai.homeio.me");
    expect(autoAppUrl("My_App", 80, at("https:", "HomeAI.homeio.me"))).toBe("https://my-app.homeai.homeio.me");
  });

  it("keeps host:port on the LAN and the tailnet", () => {
    expect(autoAppUrl("uptime-kuma", 3004, at("http:", "homeio.local"))).toBe("http://homeio.local:3004");
    expect(autoAppUrl("uptime-kuma", 3004, at("http:", "homeio.tail2688a5.ts.net"))).toBe("http://homeio.tail2688a5.ts.net:3004");
  });

  it("keeps host:port for containers Homeio did not deploy, which have no homeio.me address", () => {
    expect(autoAppUrl(null, 8095, at("https:", "homeai.homeio.me"))).toBe("https://homeai.homeio.me:8095");
  });

  it("does not treat an app subdomain or another zone as the desktop", () => {
    expect(autoAppUrl("a", 1, at("https:", "x.homeai.homeio.me"))).toBe("https://x.homeai.homeio.me:1");
    expect(autoAppUrl("a", 1, at("https:", "homeai.example.me"))).toBe("https://homeai.example.me:1");
  });
});
