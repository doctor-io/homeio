import { describe, expect, it } from "vitest";
import { parseDockerSize } from "@/lib/server/modules/files/cleanup-service";

describe("parseDockerSize", () => {
  it("reads what docker system df prints", () => {
    expect(parseDockerSize("22.3GB (45%)")).toBe(22_300_000_000);
    expect(parseDockerSize("512.5MB")).toBe(512_500_000);
    expect(parseDockerSize("0B (0%)")).toBe(0);
    expect(parseDockerSize("")).toBe(0);
  });
});
