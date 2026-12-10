import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { placeName } from "@/lib/server/modules/photos/places";

describe("place names", () => {
  it("names the nearest town with its country", async () => {
    expect(await placeName(36.7538, 3.0588)).toBe("Algiers, Algeria");
    expect(await placeName(48.8566, 2.3522)).toBe("Paris, France");
    expect(await placeName(64.1466, -21.9426)).toBe("Reykjavík, Iceland");
  });

  it("says nothing at sea or far from any town, rather than guess", async () => {
    expect(await placeName(0, -30)).toBeNull();
  });
});
