import { describe, expect, it } from "vitest";
import { publishedPorts } from "@/lib/server/modules/docker/stats";

describe("publishedPorts", () => {
  it("lists each host port once, ignoring unpublished ones", () => {
    expect(
      publishedPorts({
        Ports: [
          { IP: "0.0.0.0", PrivatePort: 80, PublicPort: 8080, Type: "tcp" },
          { IP: "::", PrivatePort: 80, PublicPort: 8080, Type: "tcp" },
          { PrivatePort: 5432, Type: "tcp" },
          { IP: "0.0.0.0", PrivatePort: 53, PublicPort: 53, Type: "udp" },
        ],
      }),
    ).toEqual([
      { port: 53, protocol: "udp" },
      { port: 8080, protocol: "tcp" },
    ]);
    expect(publishedPorts({})).toEqual([]);
  });
});
