import { describe, expect, it } from "vitest";
import {
  describeDockerEndpoint, dockerRequestOptions, isDockerUnreachableError,
  parseDockerEndpoint,
} from "../endpoint";

describe("Docker endpoint resolution (one place for every client)", () => {
  it("defaults to the local socket", () => {
    expect(parseDockerEndpoint({})).toEqual({
      kind: "unix", socketPath: "/var/run/docker.sock",
    });
    expect(parseDockerEndpoint({ DOCKER_SOCKET_PATH: "/run/docker.sock" }))
      .toEqual({ kind: "unix", socketPath: "/run/docker.sock" });
  });

  it("honours DOCKER_HOST tcp (Docker-in-Docker lab) with and without a port", () => {
    expect(parseDockerEndpoint({
      DOCKER_HOST: "tcp://primary-docker:2375", DOCKER_SOCKET_PATH: "/var/run/docker.sock",
    })).toEqual({ kind: "tcp", host: "primary-docker", port: 2375 });
    expect(parseDockerEndpoint({ DOCKER_HOST: "tcp://172.28.0.21" }))
      .toEqual({ kind: "tcp", host: "172.28.0.21", port: 2375 });
    expect(parseDockerEndpoint({ DOCKER_HOST: "tcp://[::1]:2376" }))
      .toEqual({ kind: "tcp", host: "::1", port: 2376 });
    expect(dockerRequestOptions({ kind: "tcp", host: "h", port: 2375 }))
      .toEqual({ host: "h", port: 2375 });
  });

  it("honours unix:// and falls back safely on anything else", () => {
    expect(parseDockerEndpoint({ DOCKER_HOST: "unix:///run/user/docker.sock" }))
      .toEqual({ kind: "unix", socketPath: "/run/user/docker.sock" });
    expect(parseDockerEndpoint({ DOCKER_HOST: "ssh://host" }).kind).toBe("unix");
    expect(parseDockerEndpoint({ DOCKER_HOST: "tcp://host:notaport" }).kind).toBe("unix");
    expect(parseDockerEndpoint({ DOCKER_HOST: "  " }).kind).toBe("unix");
    expect(describeDockerEndpoint({ kind: "tcp", host: "h", port: 2375 }))
      .toBe("tcp://h:2375");
  });

  it("classifies unreachable Docker separately from Docker errors", () => {
    const enoent = Object.assign(new Error("connect ENOENT /var/run/docker.sock"),
      { code: "ENOENT" });
    expect(isDockerUnreachableError(enoent)).toBe(true);
    expect(isDockerUnreachableError(new Error("Docker API failed (500): boom"))).toBe(false);
  });
});
