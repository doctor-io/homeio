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

  it("puts the web port's line first, so a later port override edits that line", () => {
    const parsed = load(
      composeFromContainers(
        "portainer",
        [{ container: { ...container, HostConfig: { RestartPolicy: {}, PortBindings: { "8000/tcp": [{ HostPort: "8000" }], "9443/tcp": [{ HostPort: "9443" }] } } }, image: {} }],
        { webPort: 9443 },
      ),
    ) as { services: Record<string, { ports: string[] }> };
    expect(parsed.services.web.ports).toEqual(["9443:9443", "8000:8000"]);
  });

  it("escapes $ in healthcheck commands", () => {
    const test = ["CMD-SHELL", "pg_isready -U $" + "{POSTGRES_USER}"];
    const parsed = load(
      composeFromContainers("db", [{ container: { ...container, Config: { ...container.Config, Healthcheck: { Test: test } } }, image: {} }]),
    ) as { services: Record<string, { healthcheck: { test: string[] } }> };
    expect(parsed.services.web.healthcheck.test).toEqual(["CMD-SHELL", "pg_isready -U $$" + "{POSTGRES_USER}"]);
  });

  it("keeps fixed addresses, GPUs and the other host settings an app relies on", () => {
    const parsed = load(
      composeFromContainers("pihole", [
        {
          container: {
            ...container,
            Id: "abcdef1234567890",
            Config: { ...container.Config, Hostname: "pihole", MacAddress: "02:42:c0:a8:01:35" },
            HostConfig: {
              NetworkMode: "lan",
              RestartPolicy: {},
              ShmSize: 268435456,
              CapDrop: ["ALL"],
              SecurityOpt: ["no-new-privileges"],
              Sysctls: { "net.ipv4.ip_forward": "1" },
              Tmpfs: { "/run": "" },
              Dns: ["1.1.1.1"],
              Ulimits: [{ Name: "nofile", Soft: 1024, Hard: 2048 }],
              DeviceRequests: [{ Driver: "nvidia", Count: -1, Capabilities: [["gpu"]] }],
            },
            NetworkSettings: { Networks: { lan: { IPAMConfig: { IPv4Address: "192.168.1.53" } } } },
          },
          image: {},
        },
      ]),
    ) as { services: Record<string, Record<string, unknown>> };
    expect(parsed.services.web).toMatchObject({
      hostname: "pihole",
      mac_address: "02:42:c0:a8:01:35",
      shm_size: 268435456,
      cap_drop: ["ALL"],
      security_opt: ["no-new-privileges"],
      sysctls: { "net.ipv4.ip_forward": "1" },
      tmpfs: ["/run"],
      dns: ["1.1.1.1"],
      ulimits: { nofile: { soft: 1024, hard: 2048 } },
      deploy: { resources: { reservations: { devices: [{ driver: "nvidia", count: "all", capabilities: ["gpu"] }] } } },
      networks: { lan: { ipv4_address: "192.168.1.53" } },
    });
  });

  it("leaves out Docker's default hostname", () => {
    const parsed = load(
      composeFromContainers("x", [{ container: { ...container, Id: "abcdef1234567890", Config: { ...container.Config, Hostname: "abcdef123456" } }, image: {} }]),
    ) as { services: Record<string, Record<string, unknown>> };
    expect(parsed.services.web.hostname).toBeUndefined();
  });
});
