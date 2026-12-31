import "server-only";

import { setTimeout as sleep } from "node:timers/promises";
import { ClusterStateError } from "./state";

export const HA_CHUNK_BYTES = 256 * 1024;
export const HA_DEFAULT_RATE = 8 * 1024 * 1024;
const CAPACITY_CHECK_BYTES = 16 * 1024 * 1024;
const CAPACITY_CHECK_MS = 5000;

function within(value: number, min: number, max: number) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

export type ChunkGate = {
  /** Reserve and pace bytes before reading/writing them. One chunk in flight;
   * the adapter must obey its declared byte limit and cancellation signal. */
  chunk<T>(bytes: number, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
};

/** One process-local replication budget, owned by the native coordinator.
 * This is not a cross-process lock, ownership grant, data-integrity proof or
 * storage reservation. The durable operation journal and workload guard are
 * separate requirements. No background timers, queue, or parallel workers. */
export class ReplicationBudget {
  private active = false;

  constructor(private readonly bytesPerSecond = HA_DEFAULT_RATE) {
    if (!within(bytesPerSecond, 64 * 1024, 128 * 1024 * 1024)) throw new ClusterStateError("invalid");
  }

  async run<T>(
    signal: AbortSignal,
    checkCapacity: (signal: AbortSignal) => Promise<void>,
    transfer: (gate: ChunkGate) => Promise<T>,
  ): Promise<T> {
    if (this.active) throw new ClusterStateError("busy");
    signal.throwIfAborted();
    this.active = true;
    const ended = new AbortController();
    const operation = AbortSignal.any([signal, ended.signal]);
    const flight: { pending: Promise<unknown> | null } = { pending: null };
    let failed = false;
    let lastCapacityCheck = 0;
    let bytesSinceCheck = 0;
    let nextAllowed = 0;

    const pace = async (bytes: number) => {
      operation.throwIfAborted();
      const now = performance.now();
      if (bytesSinceCheck + bytes > CAPACITY_CHECK_BYTES || now - lastCapacityCheck >= CAPACITY_CHECK_MS) {
        await checkCapacity(operation);
        operation.throwIfAborted();
        lastCapacityCheck = performance.now();
        bytesSinceCheck = 0;
      }
      const delay = Math.max(0, nextAllowed - performance.now());
      if (delay > 0) await sleep(Math.ceil(delay), undefined, { signal: operation });
      operation.throwIfAborted();
      // No accumulated burst credit after idle. The first chunk can pass
      // immediately; each subsequent chunk waits for the preceding bytes.
      nextAllowed = performance.now() + bytes * 1000 / this.bytesPerSecond;
      bytesSinceCheck += bytes;
    };

    const gate: ChunkGate = {
      chunk: <R>(bytes: number, work: (signal: AbortSignal) => Promise<R>): Promise<R> => {
        if (failed || operation.aborted) return Promise.reject(new ClusterStateError("conflict", "transfer-budget-conflict"));
        if (flight.pending) return Promise.reject(new ClusterStateError("busy"));
        if (!within(bytes, 1, HA_CHUNK_BYTES)) return Promise.reject(new ClusterStateError("invalid"));
        const pending = Promise.resolve().then(async () => {
          await pace(bytes);
          const result = await work(operation);
          operation.throwIfAborted();
          return result;
        }).catch(error => {
          failed = true;
          throw error;
        }).finally(() => { flight.pending = null; });
        flight.pending = pending;
        // Observe rejection even if a buggy adapter discarded this promise.
        // Awaiting the original promise still rejects to the caller.
        void pending.catch(() => undefined);
        return pending;
      },
    };

    try {
      await checkCapacity(operation);
      operation.throwIfAborted();
      lastCapacityCheck = performance.now();
      const result = await transfer(gate);
      if (flight.pending || failed) throw new ClusterStateError("conflict", "transfer-budget-conflict");
      operation.throwIfAborted();
      return result;
    } finally {
      ended.abort();
      // Never release the process gate while an unawaited adapter is still
      // running. Adapters must honor AbortSignal; refusing is fail-closed.
      if (flight.pending) await flight.pending.catch(() => undefined);
      this.active = false;
    }
  }
}
