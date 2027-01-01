import "server-only";

import { z } from "zod";
import { parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import { ClusterStateError } from "./state";

const pathSchema = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  kind: z.enum(["lan", "tailscale", "vpn"]),
  endpoint: z.unknown(),
});
export type PeerPath = Omit<z.infer<typeof pathSchema>, "endpoint"> & { endpoint: PrivateEndpoint };
export type ProbeResult = "reachable" | "unreachable" | "identity-mismatch" | "scope-mismatch";
type Failure = { failures: number; retryAt: number };
const preference = { lan: 0, tailscale: 1, vpn: 2 };

function parsePaths(input: unknown): PeerPath[] {
  const result = z.array(pathSchema).min(1).max(4).safeParse(input);
  if (!result.success) throw new ClusterStateError("invalid");
  const paths = result.data.map(path => ({ ...path, endpoint: parsePrivateEndpoint(path.endpoint) }));
  if (new Set(paths.map(path => path.id)).size !== paths.length ||
      new Set(paths.map(path => `${path.endpoint.host}|${path.endpoint.port}`)).size !== paths.length) {
    throw new ClusterStateError("invalid");
  }
  return paths.sort((a, b) => preference[a.kind] - preference[b.kind]);
}

/** No background polling, DNS or discovery. Probe only on demand, in preferred
 * LAN -> existing Tailscale -> private VPN order. A verified identity/scope
 * mismatch halts rather than being hidden by fallback. The probe adapter must
 * honor cancellation and use actual pinned mTLS + fresh membership checks.
 * Selection is routing only; each operation still needs authorization.
 * Never retry a possibly committed non-idempotent operation on another path. */
export class PrivatePathSelector {
  private readonly paths: PeerPath[];
  private readonly failures = new Map<string, Failure>();
  private busy = false;

  constructor(input: unknown, private readonly now: () => number = () => performance.now()) {
    this.paths = parsePaths(input);
  }

  async choose(probe: (path: PeerPath, signal: AbortSignal) => Promise<ProbeResult>, signal: AbortSignal): Promise<PeerPath> {
    if (this.busy) throw new ClusterStateError("busy");
    this.busy = true;
    try {
      for (const path of this.paths) {
        signal.throwIfAborted();
        if ((this.failures.get(path.id)?.retryAt ?? 0) > this.now()) continue;
        const timeout = AbortSignal.timeout(3000);
        const attempt = AbortSignal.any([signal, timeout]);
        let result: ProbeResult;
        try { result = await probe(path, attempt); }
        catch (error) {
          signal.throwIfAborted();
          if (!timeout.aborted) throw error;
          result = "unreachable";
        }
        signal.throwIfAborted();
        if (timeout.aborted && result === "reachable") result = "unreachable";
        if (result === "reachable") {
          this.failures.delete(path.id);
          return path;
        }
        if (result !== "unreachable") throw new ClusterStateError("conflict");
        this.noteTransportFailure(path.id);
      }
      throw new ClusterStateError("missing");
    } finally { this.busy = false; }
  }

  /** Call only for a definite transport failure. This schedules no timer;
   * later demand-driven probes honor bounded exponential cooldown. */
  noteTransportFailure(pathId: string): void {
    if (!this.paths.some(path => path.id === pathId)) throw new ClusterStateError("invalid");
    const failures = Math.min((this.failures.get(pathId)?.failures ?? 0) + 1, 6);
    this.failures.set(pathId, { failures, retryAt: this.now() + Math.min(30_000, 1000 * 2 ** (failures - 1)) });
  }
}
