import "server-only";

import { z } from "zod";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { realpath } from "node:fs/promises";
import { ClusterStateError, parseClusterState, type ClusterState } from "./state";
import { LocalRecordStore } from "./local-record";

const markerSchema = z.strictObject({
  version: z.literal(1),
  nodeId: z.uuid(),
  clusterId: z.uuid(),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export type EnrollmentMarker = z.infer<typeof markerSchema>;

export function parseEnrollmentMarker(value: unknown): EnrollmentMarker {
  const marker = markerSchema.safeParse(value);
  if (!marker.success) throw new ClusterStateError("invalid");
  return marker.data;
}

export function markerForState(value: ClusterState): EnrollmentMarker {
  const state = parseClusterState(value);
  if (!state.membership) throw new ClusterStateError("conflict");
  return {
    version: 1, nodeId: state.nodeId, clusterId: state.membership.clusterId,
    revision: state.revision, generation: state.membership.generation,
  };
}

function same(a: EnrollmentMarker, b: EnrollmentMarker) {
  return a.nodeId === b.nodeId && a.clusterId === b.clusterId &&
    a.revision === b.revision && a.generation === b.generation;
}

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith("../"));
}

function assertSeparate(markerDirectory: string, stateDirectory: string) {
  if (contains(markerDirectory, stateDirectory) || contains(stateDirectory, markerDirectory)) {
    throw new ClusterStateError("unsafe-path");
  }
}

/** Keep the marker outside the cluster state tree and all backup/replication
 * roots. Paths must come from trusted native-install configuration with private
 * parents; the installer still has to provision and validate these locations.
 *
 * State and marker writes are deliberately NOT treated as one atomic operation.
 * On an interruption, a mismatch blocks startup; never silently reconcile.
 */
export class EnrollmentMarkerStore {
  private readonly record: LocalRecordStore<EnrollmentMarker>;

  constructor(private readonly markerDirectory: string, private readonly stateDirectory: string) {
    if (!isAbsolute(markerDirectory) || !isAbsolute(stateDirectory)) throw new ClusterStateError("unsafe-path");
    assertSeparate(resolve(markerDirectory), resolve(stateDirectory));
    this.record = new LocalRecordStore(markerDirectory, "enrollment.json", parseEnrollmentMarker);
  }

  private async assertCanonicalSeparation() {
    // Native installation must provide existing trusted parent directories.
    // Resolve parent aliases even when the record directory has not been created.
    const canonical = async (directory: string) => join(await realpath(dirname(directory)), basename(directory));
    const [marker, state] = await Promise.all([canonical(this.markerDirectory), canonical(this.stateDirectory)]);
    assertSeparate(marker, state);
  }

  async load(): Promise<EnrollmentMarker> {
    await this.assertCanonicalSeparation();
    return this.record.load();
  }

  /** Only after explicit, authenticated enrollment; never missing-file repair. */
  async initialize(state: ClusterState): Promise<EnrollmentMarker> {
    const expected = markerForState(state);
    await this.assertCanonicalSeparation();
    const record = await this.record.initialize(() => expected);
    if (!same(record, expected)) throw new ClusterStateError("conflict");
    return record;
  }

  /** After a durable state CAS; rejects stale marker, identity and generation changes. */
  async advance(expected: EnrollmentMarker, state: ClusterState): Promise<EnrollmentMarker> {
    await this.assertCanonicalSeparation();
    const previous = parseEnrollmentMarker(expected);
    const next = markerForState(state);
    return this.record.update(current => {
      if (!same(current, previous) || current.nodeId !== next.nodeId || current.clusterId !== next.clusterId ||
          next.revision !== current.revision + 1 || next.generation < current.generation ||
          next.generation > current.generation + 1) throw new ClusterStateError("conflict");
      return next;
    });
  }
}
