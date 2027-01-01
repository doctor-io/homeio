import "server-only";

import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { ClusterStateError } from "./state";

const datasetId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/);
const canonicalPath = z.string().max(4096).refine(value =>
  value.startsWith("/") && value === path.posix.resolve(value) &&
  Buffer.from(value).toString("utf8") === value && !/[\\\x00-\x1f\x7f]/.test(value));
const rootSchema = z.strictObject({
  path: canonicalPath,
  filesystemId: z.string().regex(/^dev-\d+:\d+$/),
  mountId: z.string().regex(/^\d+$/),
  filesystemPath: canonicalPath,
  inode: z.string().regex(/^(0|[1-9]\d{0,19})$/),
  localPersistent: z.boolean(),
});
const selectedSchema = rootSchema.extend({ datasetId });
const schema = z.strictObject({
  planDigest: z.string().regex(/^[a-f0-9]{64}$/),
  expectedDatasetIds: z.array(datasetId).min(1).max(512),
  selected: z.array(selectedSchema).min(1).max(512),
  // Installer/coordinator supplies all actual host-local metadata roots,
  // live DB storage, backup/staging, identities and other excluded directories.
  protectedRoots: z.array(rootSchema).min(1).max(128),
});
type Root = z.infer<typeof rootSchema>;

const systemPaths = [
  "/etc", "/proc", "/sys", "/dev", "/run", "/boot", "/usr", "/var/log",
  "/var/lib/docker", "/var/lib/postgresql", "/var/lib/tailscale", "/root/.ssh",
];
function contains(a: string, b: string) {
  return a === "/" || a === b || b.startsWith(a + "/");
}
function overlaps(a: string, b: string) {
  return contains(a, b) || contains(b, a);
}
function collides(a: Root, b: Root) {
  return overlaps(a.path, b.path) || (a.filesystemId === b.filesystemId &&
    (a.inode === b.inode || overlaps(a.filesystemPath, b.filesystemPath)));
}
function encode(root: Root) {
  return [root.path, root.filesystemId, root.mountId, root.filesystemPath, root.inode, root.localPersistent];
}

/** Local plan binding only. Inputs must be collected from trusted native
 * configuration using inspectManagedRoot (not network-provided paths), and
 * recomputed immediately before every write phase. The coordinator must
 * additionally enforce the complete protected-root inventory, mount boundaries
 * within each selected root, filesystem capabilities, and workload locks. */
export function bindManagedLayout(input: unknown): string {
  const result = schema.safeParse(input);
  if (!result.success) throw new ClusterStateError("invalid");
  const { planDigest, expectedDatasetIds, selected, protectedRoots } = result.data;
  const ids = new Set(expectedDatasetIds);
  if (ids.size !== expectedDatasetIds.length || new Set(selected.map(root => root.datasetId)).size !== selected.length ||
      selected.length !== ids.size || !selected.every(root => ids.has(root.datasetId))) {
    throw new ClusterStateError("conflict");
  }
  for (let i = 0; i < selected.length; i++) {
    const root = selected[i];
    if (!root.localPersistent || root.path === "/" || root.filesystemPath === "/" ||
        systemPaths.some(system => overlaps(system, root.path)) ||
        protectedRoots.some(protectedRoot => collides(root, protectedRoot)) ||
        selected.slice(0, i).some(previous => collides(root, previous))) {
      throw new ClusterStateError("unsafe-path");
    }
  }
  const managed = selected.map(root => JSON.stringify([root.datasetId, encode(root)])).sort();
  const excluded = protectedRoots.map(root => JSON.stringify(encode(root))).sort();
  return createHash("sha256").update(JSON.stringify(["homeio-ha-managed-layout-v1", planDigest, managed, excluded])).digest("hex");
}
