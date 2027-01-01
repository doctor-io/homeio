import "server-only";

import { LocalRecordStore } from "./local-record";
import { ClusterStateError, newStandaloneState, parseClusterState, validateSuccessor, type ClusterState } from "./state";

/** No I/O until a caller explicitly invokes a method; no timers or listeners. */
export class ClusterStateStore {
  private readonly record: LocalRecordStore<ClusterState>;

  constructor(directory: string) {
    this.record = new LocalRecordStore(directory, "state.json", parseClusterState);
  }

  load(): Promise<ClusterState> {
    return this.record.load();
  }

  /** Display-only snapshot (see LocalRecordStore.loadSnapshot). */
  loadSnapshot(): Promise<ClusterState> {
    return this.record.loadSnapshot();
  }

  /** For a confirmed fresh local installation only, not missing-state recovery. */
  initialize(): Promise<ClusterState> {
    return this.record.initialize(newStandaloneState);
  }

  /** Storage CAS only. Promotion will require a separate authenticated state machine. */
  compareAndSwap(expectedRevision: number, candidate: unknown): Promise<ClusterState> {
    return this.record.update(previous => {
      if (previous.revision !== expectedRevision) throw new ClusterStateError("conflict");
      return validateSuccessor(previous, candidate);
    });
  }
}
