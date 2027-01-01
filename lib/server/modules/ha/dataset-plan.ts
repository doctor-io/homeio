import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { HaConfig } from "./config";

/**
 * Which folders Homeio copies to the backup computer, worked out
 * automatically — never typed by hand. The set always covers:
 * - the Homeio database (its own saved-copy dataset),
 * - the files folder,
 * - the app stacks folder (each app's compose file and settings),
 * - the app data folder (each app's data).
 *
 * Folders often sit inside each other (in the Docker lab the app data
 * folder is inside the files folder, and the stacks folder is separate;
 * on a native install stacks and app data can be the same folder). A
 * folder already inside a copied folder needs no second dataset — copying
 * it twice would double the work and the saved setup forbids overlapping
 * folders — so the plan keeps only the outermost folders and reports what
 * each one covers.
 */
export type HaDatasetRoots = {
  filesRoot: string;
  stacksRoot: string;
  appDataRoot: string;
};

export type HaDatasetCandidate = {
  datasetId: string;
  kind: "files" | "stack";
  root: string;
  /** Plain name for messages and docs. */
  label: string;
};

const MAX_SPOOL_BYTES = 256 * 1024 * 1024;

export function haDatasetCandidates(roots: HaDatasetRoots): HaDatasetCandidate[] {
  return [
    { datasetId: "files", kind: "files", root: resolve(roots.filesRoot), label: "files folder" },
    { datasetId: "app-stacks", kind: "stack", root: resolve(roots.stacksRoot), label: "app stacks folder" },
    { datasetId: "app-data", kind: "files", root: resolve(roots.appDataRoot), label: "app data folder" },
  ];
}

export function withinHaRoot(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

type DatasetPlanEntry = HaConfig["datasets"][number];

/** The automatic dataset set for a fresh setup. */
export function planDefaultHaDatasets(input: HaDatasetRoots & { stagingRoot: string }): {
  datasets: DatasetPlanEntry[];
  sourceRoots: Record<string, string>;
  stagingRoots: Record<string, string>;
  /** candidate datasetId -> datasetId of the copied folder that covers it */
  coveredBy: Record<string, string>;
} {
  const candidates = haDatasetCandidates(input);
  const kept: HaDatasetCandidate[] = [];
  const coveredBy: Record<string, string> = {};
  for (const candidate of candidates) {
    const cover = kept.find((other) => withinHaRoot(other.root, candidate.root));
    if (cover) {
      coveredBy[candidate.datasetId] = cover.datasetId;
      continue;
    }
    // A wider folder replaces narrower ones already kept (they are inside
    // it, so it covers them); equal folders keep the earlier name.
    for (let index = kept.length - 1; index >= 0; index--) {
      if (withinHaRoot(candidate.root, kept[index].root)) {
        coveredBy[kept[index].datasetId] = candidate.datasetId;
        kept.splice(index, 1);
      }
    }
    kept.push(candidate);
    coveredBy[candidate.datasetId] = candidate.datasetId;
  }
  // Stable order on both computers: database, files, app stacks, app data.
  const order = ["files", "app-stacks", "app-data"];
  kept.sort((a, b) => order.indexOf(a.datasetId) - order.indexOf(b.datasetId));
  const stagingRoot = resolve(input.stagingRoot);
  return {
    datasets: [
      {
        datasetId: "homeio-db", kind: "database-checkpoint",
        consistency: "logical-dump", maxSpoolBytes: MAX_SPOOL_BYTES,
      },
      ...kept.map((candidate) => ({
        datasetId: candidate.datasetId, kind: candidate.kind,
        consistency: "quiesced" as const, maxSpoolBytes: MAX_SPOOL_BYTES,
      })),
    ],
    sourceRoots: Object.fromEntries(kept.map((c) => [c.datasetId, c.root])),
    stagingRoots: {
      "homeio-db": join(stagingRoot, "homeio-db"),
      ...Object.fromEntries(kept.map((c) => [c.datasetId, join(stagingRoot, c.datasetId)])),
    },
    coveredBy,
  };
}

/**
 * Upgrade a saved setup that predates automatic app folders (for example
 * an already-approved pair whose saved set is only database + files) so
 * the app stacks and app data folders are copied too — without joining
 * again. Both computers run this same deterministic upgrade on their own
 * saved setup when it is loaded or saved, so both end up with the same
 * dataset set. The approved plan digest and layout digest are deliberately
 * left unchanged: they bind the approval both computers already agreed,
 * and the checkpoint itself lists the datasets being copied, which the
 * receiving computer checks against its own upgraded set. A computer that
 * has not upgraded yet therefore refuses the copy instead of silently
 * accepting a set it did not expect.
 *
 * Returns null when the saved set already covers every folder.
 */
export function reconcileHaConfigDatasets(
  config: HaConfig,
  roots: HaDatasetRoots,
): { config: HaConfig; added: string[] } | null {
  const candidates = haDatasetCandidates(roots);
  const datasets = config.datasets.map((dataset) => ({ ...dataset }));
  const sourceRoots = { ...config.sourceRoots };
  const stagingRoots = { ...config.stagingRoots };
  const added: string[] = [];
  const stagingBase = dirname(
    stagingRoots.files ?? Object.values(stagingRoots)[0] ?? "/ha-staging",
  );

  for (const candidate of candidates) {
    const covered = Object.values(sourceRoots)
      .some((root) => withinHaRoot(root, candidate.root));
    if (covered) continue;
    const inside = datasets.filter((dataset) =>
      dataset.kind !== "database-checkpoint" &&
      sourceRoots[dataset.datasetId] &&
      withinHaRoot(candidate.root, sourceRoots[dataset.datasetId]));
    if (inside.length > 0) {
      // The automatic folder is wider than a saved one: widen that dataset
      // to cover it and drop narrower datasets now inside it.
      const [first, ...rest] = inside;
      sourceRoots[first.datasetId] = candidate.root;
      for (const dataset of rest) {
        datasets.splice(datasets.indexOf(dataset), 1);
        delete sourceRoots[dataset.datasetId];
        delete stagingRoots[dataset.datasetId];
      }
      added.push(candidate.datasetId);
      continue;
    }
    let datasetId = candidate.datasetId;
    if (datasets.some((dataset) => dataset.datasetId === datasetId)) {
      datasetId = `${candidate.datasetId}-auto`;
    }
    datasets.push({
      datasetId, kind: candidate.kind,
      consistency: "quiesced", maxSpoolBytes: MAX_SPOOL_BYTES,
    });
    sourceRoots[datasetId] = candidate.root;
    stagingRoots[datasetId] = join(stagingBase, datasetId);
    added.push(candidate.datasetId);
  }
  if (added.length === 0) return null;
  return { config: { ...config, datasets, sourceRoots, stagingRoots }, added };
}

/** Whether every automatic folder is inside the saved copied folders. */
export function haConfigCoversAppFolders(config: HaConfig, roots: HaDatasetRoots): boolean {
  const copied = Object.values(config.sourceRoots);
  return haDatasetCandidates(roots)
    .every((candidate) => copied.some((root) => withinHaRoot(root, candidate.root)));
}
