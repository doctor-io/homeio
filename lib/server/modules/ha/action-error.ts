import "server-only";

/** Operator-facing HA failure: plain-language message plus optional
 * field-level reasons the UI can attach to the exact input. Never carries
 * secrets, tokens, join codes, or private paths beyond what the operator
 * themselves typed. */
export class HaActionError extends Error {
  constructor(
    message: string,
    readonly fields: { field: string; message: string }[] = [],
    readonly status: 400 | 409 = 400,
  ) {
    super(message);
    this.name = "HaActionError";
  }
}

export const DOCKER_SOCKET_MESSAGE =
  "Docker is not reachable on this node (no Docker socket). HA needs each " +
  "node to control its own Docker daemon so workloads can be fenced during " +
  "failover — do not share one host socket between both nodes, that breaks " +
  "fencing. In the test lab use compose.ha-test.yml, which gives each node " +
  "its own Docker-in-Docker sidecar; on real machines run Homeio where it " +
  "can reach that machine's Docker socket.";
