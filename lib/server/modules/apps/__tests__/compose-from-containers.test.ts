import { load } from "js-yaml";
import { describe, expect, it } from "vitest";
import { composeFromContainers, type InspectedContainer } from "@/lib/server/modules/apps/compose-from-containers";

const container: InspectedContainer = {
  Name: "/budget",
  Config: {
    Image: "actualbudget/actual:latest",
    Env: ["PATH=/usr/bin", "SECRET=a$b"],
    Cmd: ["node", "app.js"],
    Labels: { "com.docker.compose.service": "web", "com.docker.compose.depends_on": "db:service_healthy:false", keep: "me", fromImage: "x" },
  },
  HostConfig: {
    NetworkMode: "budget_default",
    RestartPolicy: { Name: "unless-stopped" },
    PortBindings: { "5006/tcp": [{ HostIp: "", HostPort: "12052" }, { HostIp: "::", HostPort: "12052" }], "53/udp": [{ HostIp: "127.0.0.1", HostPort: "53" }] },
  },
  Mounts: [
    { Type: "bind", Source: "/DATA/AppData/budget", Destination: "/data", RW: true },
    { Type: "volume", Name: "budget_cache", Source: "/var/lib/docker/x", Destination: "/cache", RW: false },
  ],
  NetworkSettings: { Networks: { budget_default: {} } },
};

describe("composeFromContainers", () => {
  it("keeps what makes the app itself and leaves out what the image already says", () => {
    const parsed = load(
      composeFromContainers("budget", [
        { container, image: { Config: { Env: ["PATH=/usr/bin"], Cmd: ["node", "app.js"], Labels: { fromImage: "x" } } } },
      ]),
    ) as { name: string; services: Record<string, Record<string, unknown>>; volumes: unknown; networks?: unknown };

    expect(parsed.name).toBe("budget");
    expect(parsed.services.web).toEqual({
      image: "actualbudget/actual:latest",
      container_name: "budget",
      restart: "unless-stopped",
      environment: ["SECRET=a$$b"],
      labels: { keep: "me" },
      depends_on: { db: { condition: "service_healthy" } },
      ports: ["12052:5006", "127.0.0.1:53:53/udp"],
      volumes: ["/DATA/AppData/budget:/data", "budget_cache:/cache:ro"],
    });
    expect(parsed.volumes).toEqual({ budget_cache: { external: true } });
    expect(parsed.networks).toBeUndefined();
  });

  it("keeps host networking and outside networks", () => {
    const host = load(composeFromContainers("p", [{ container: { ...container, HostConfig: { NetworkMode: "host" } }, image: {} }])) as { services: { web: Record<string, unknown> } };
    expect(host.services.web.network_mode).toBe("host");
    expect(host.services.web.ports).toBeUndefined();

    // Docker's own bridge is a mode, not a network the file could declare.
    const bridge = load(composeFromContainers("p", [{ container: { ...container, HostConfig: { ...container.HostConfig, NetworkMode: "bridge" }, NetworkSettings: { Networks: { bridge: {} } } }, image: {} }])) as {
      services: { web: Record<string, unknown> };
      networks?: unknown;
    };
    expect(bridge.services.web.network_mode).toBe("bridge");
    expect(bridge.services.web.networks).toBeUndefined();
    expect(bridge.services.web.ports).toContain("12052:5006");
    expect(bridge.networks).toBeUndefined();

    const shared = load(composeFromContainers("p", [{ container: { ...container, NetworkSettings: { Networks: { p_default: {}, proxy: {} } } }, image: {} }])) as {
      services: { web: { networks: string[] } };
      networks: unknown;
    };
    expect(shared.services.web.networks).toEqual(["default", "proxy"]);
    expect(shared.networks).toEqual({ proxy: { external: true } });
  });
});
