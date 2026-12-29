import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ReplicaManifest, type ManifestScope } from "../replica-manifest";

const scope: ManifestScope = {
  version: 1, clusterId: randomUUID(), generation: 1,
  sourceNodeId: randomUUID(), targetNodeId: randomUUID(), checkpointId: randomUUID(),
  previousCheckpointDigest: null, planDigest: "a".repeat(64), datasetId: "documents",
};
const meta = { mode: 0o700, uid: 1000, gid: 1000, mtimeNs: "1712345678000000000" };
const dir = (path: string) => ({ ...meta, kind: "directory", path });
const file = (path: string, bytes = 23) => ({ ...meta, kind: "file", path, bytes, sha256: "b".repeat(64) });

describe("streaming HA replica manifest", () => {
  it("binds ordered paths, bytes, metadata and exact scope to one stable digest", () => {
    const entries = [dir(""), dir("a"), file("a/x"), file("a-"), file("b", 100)];
    const a = new ReplicaManifest(scope);
    const descriptors = entries.map(entry => a.append(entry));
    const first = a.finish();
    expect(first).toMatchObject({ entries: 5, files: 3, bytes: 146, largestFile: 100 });
    expect(descriptors[2]).toMatchObject({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), bytes: 23 });
    const b = new ReplicaManifest({ ...scope });
    expect(entries.map(entry => b.append(entry))).toEqual(descriptors);
    expect(b.finish()).toEqual(first);
    const c = new ReplicaManifest({ ...scope, generation: 2 });
    entries.forEach(entry => c.append(entry));
    expect(c.finish().digest).not.toBe(first.digest);
    expect(() => a.append(file("c"))).toThrow();
  });

  it("requires a root, parents and strict depth-first order; invalid entries poison the stream", () => {
    const scenarios = [
      [file("a")], [dir(""), file("a/b")], [dir(""), file("a"), file("a/x")],
      [dir(""), file("a"), file("a")], [dir(""), file("b"), file("a")],
      [dir(""), dir("a"), file("a-"), file("a/x")],
    ];
    for (const entries of scenarios) {
      const manifest = new ReplicaManifest(scope);
      expect(() => entries.forEach(entry => manifest.append(entry))).toThrow();
      expect(() => manifest.finish()).toThrow();
    }
  });

  it("blocks traversal, unsupported types/modes, ambiguous names and overlarge manifests", () => {
    for (const bad of [
      file("/etc"), file("../secret"), file("x//y"), file("x\\y"), file("x\0y"),
      file("a".repeat(256)), { ...file("a"), mode: 0o4755 },
      { ...file("a"), kind: "symlink" }, { ...file("a"), mtimeNs: "9223372036854775808" }, { ...file("a"), mtimeNs: "not-an-integer" },
    ]) {
      const manifest = new ReplicaManifest(scope);
      manifest.append(dir(""));
      expect(() => manifest.append(bad)).toThrow();
      expect(() => manifest.finish()).toThrow();
    }
    const limited = new ReplicaManifest(scope, 2);
    limited.append(dir(""));
    limited.append(file("a"));
    expect(() => limited.append(file("b"))).toThrow();
    const overflow = new ReplicaManifest(scope);
    overflow.append(dir(""));
    overflow.append(file("a", Number.MAX_SAFE_INTEGER));
    expect(() => overflow.append(file("b", 1))).toThrow();
  });

  it("keeps path order byte-exact and detects changes to contents, identity and metadata", () => {
    const make = (last: ReturnType<typeof file>) => {
      const manifest = new ReplicaManifest(scope);
      manifest.append(dir(""));
      manifest.append(file("A"));
      manifest.append(last);
      return manifest.finish();
    };
    const original = make(file("a"));
    expect(make({ ...file("a"), sha256: "c".repeat(64) }).digest).not.toBe(original.digest);
    expect(make({ ...file("a"), uid: 2000 }).digest).not.toBe(original.digest);
    expect(make(file("b")).digest).not.toBe(original.digest);
  });
});
