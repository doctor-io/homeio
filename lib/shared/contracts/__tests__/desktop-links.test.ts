import { describe, expect, it } from "vitest";
import { desktopLinkInputSchema } from "@/lib/shared/contracts/desktop-links";

describe("desktop link input", () => {
  it("keeps an http(s) link and turns an empty icon into null", () => {
    expect(desktopLinkInputSchema.parse({ name: " Proxmox ", url: "https://192.168.1.39:8006", iconUrl: "" })).toEqual({
      name: "Proxmox",
      url: "https://192.168.1.39:8006",
      iconUrl: null,
    });
  });

  it.each(["javascript:alert(1)", "data:text/html,x", "ftp://host", "not a url", ""])("refuses %s as an address", (url) => {
    expect(desktopLinkInputSchema.safeParse({ name: "X", url }).success).toBe(false);
  });

  it("refuses a missing name and a non-http icon", () => {
    expect(desktopLinkInputSchema.safeParse({ name: "  ", url: "http://a" }).success).toBe(false);
    expect(desktopLinkInputSchema.safeParse({ name: "A", url: "http://a", iconUrl: "javascript:x" }).success).toBe(false);
  });
});
