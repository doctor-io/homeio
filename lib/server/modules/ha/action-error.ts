import "server-only";

/** Operator-facing HA failure: plain-language message plus optional
 * field-level reasons the UI can attach to the exact input. Never carries
 * secrets, tokens, join codes, or private paths beyond what the operator
 * themselves typed. */
export class HaActionError extends Error {
  readonly statusCode: 400 | 409;
  constructor(
    message: string,
    readonly fields: { field: string; message: string }[] = [],
    readonly status: 400 | 409 = 400,
  ) {
    super(message);
    this.name = "HaActionError";
    this.statusCode = status;
  }
}

export const DOCKER_SOCKET_MESSAGE =
  "Docker is not reachable on this computer, so backup-computer setup cannot continue. " +
  "Each computer must control its own Docker. Do not share one Docker socket between " +
  "both computers: either computer could then restart the other computer's apps. " +
  "In the test lab, use compose.ha-test.yml, which gives each computer its own Docker. " +
  "On real computers, run Homeio where it can reach that computer's Docker.";
