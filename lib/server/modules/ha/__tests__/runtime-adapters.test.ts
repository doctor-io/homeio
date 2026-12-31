import { describe, expect, it, vi } from "vitest";
import { localDatasetEndpoint } from "../private-endpoint";
import { receiveCapacityCheck, waitForWorkloadOperation } from "../adapters";
import { parsePeerCheckpointStatus } from "../service";

describe("HA runtime adapters", () => {
  it("binds transfer ports to the local listener and rejects missing or invalid binds", () => {
    expect(localDatasetEndpoint("127.0.0.1", 47821, 1)).toEqual({ host: "127.0.0.1", port: 47823 });
    expect(() => localDatasetEndpoint(undefined, 47821, 0)).toThrow();
    expect(() => localDatasetEndpoint("8.8.8.8", 47821, 0)).toThrow();
    expect(() => localDatasetEndpoint("127.0.0.1", 65535, 0)).toThrow();
  });

  it("requires an explicit well-formed committed remote digest and blocks pending checkpoints", () => {
    expect(parsePeerCheckpointStatus({ committedCheckpointDigest: "a".repeat(64), pending: false })).toBe("a".repeat(64));
    expect(parsePeerCheckpointStatus({ committedCheckpointDigest: null, pending: false })).toBeNull();
    expect(() => parsePeerCheckpointStatus({ committedCheckpointDigest: null, pending: true })).toThrow();
    expect(() => parsePeerCheckpointStatus({ committedCheckpointDigest: "invalid", pending: false })).toThrow();
    expect(() => parsePeerCheckpointStatus({})).toThrow();
  });

  it("checks initial disk capacity and protects the reserve without double-counting received bytes", async () => {
    const gib = 1024 ** 3;
    const summary = { digest: "a".repeat(64), bytes: 2 * gib, files: 4, entries: 5, largestFile: gib };
    const capacity = { totalBytes: 10 * gib, availableBytes: 5 * gib, availableInodes: 100, localPersistent: true };
    const signal = new AbortController().signal;
    const measure = vi.fn().mockResolvedValueOnce(capacity)
      .mockResolvedValueOnce({ ...capacity, availableBytes: 2 * gib })
      .mockResolvedValueOnce({ ...capacity, availableBytes: gib });
    const check = receiveCapacityCheck("/stage", summary, 4096, measure);
    await expect(check(signal)).resolves.toBeUndefined();
    await expect(check(signal)).resolves.toBeUndefined();
    await expect(check(signal)).rejects.toThrow();
    for (const unavailable of [
      { ...capacity, availableBytes: 2 * gib },
      { ...capacity, availableInodes: 3 },
      { ...capacity, localPersistent: false },
    ]) await expect(receiveCapacityCheck("/stage", summary, 4096, async () => unavailable)(signal)).rejects.toThrow();
    await expect(check(AbortSignal.abort())).rejects.toThrow();
  });

  it("waits for actual lifecycle completion instead of accepting a queued stop", async () => {
    const read = vi.fn().mockResolvedValueOnce({ status: "queued" })
      .mockResolvedValueOnce({ status: "running" }).mockResolvedValueOnce({ status: "success" });
    await waitForWorkloadOperation("test-op", new AbortController().signal, read, 0);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("rejects failed or missing lifecycle operations and cancelled waits", async () => {
    const signal = new AbortController().signal;
    await expect(waitForWorkloadOperation("test-op", signal, async () => ({ status: "error" }), 0)).rejects.toThrow();
    await expect(waitForWorkloadOperation("test-op", signal, async () => null, 0)).rejects.toThrow();
    await expect(waitForWorkloadOperation("test-op", AbortSignal.abort(), async () => ({ status: "success" }), 0)).rejects.toThrow();
  });
});
