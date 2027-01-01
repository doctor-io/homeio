import "server-only";
import { assembleCheckpointSet, type CheckpointSet } from "./checkpoint-set";
import type { HaDatasetPlan } from "./coordinator";
import { validateDatasetOffer, type DatasetOffer } from "./dataset-stream";
import { ClusterStateError } from "./state";

/** The peer must supply exactly the locally approved inventory signed in the receipt.
 * Repeat this validation after receiving the independently reconstructed manifests. */
export function verifyCheckpointOffers(set: CheckpointSet, datasets: HaDatasetPlan[], offers: DatasetOffer[]): void {
  const conflict = (detail: string): never => {
    throw new ClusterStateError("conflict", "dataset-offers-mismatch", detail);
  };
  if (!Array.isArray(offers) || offers.length !== datasets.length) {
    return conflict(`offers=${Array.isArray(offers) ? offers.length : "invalid"} savedDatasets=${datasets.length}`);
  }
  const database = datasets.find(d => d.kind === "database-checkpoint");
  if (!database) return conflict("no database dataset in the saved copy plan");
  const manifests = offers.map(raw => {
    const offer = validateDatasetOffer(raw);
    const plan = datasets.find(d => d.datasetId === offer.scope.datasetId);
    if (!plan) return conflict(`dataset=${offer.scope.datasetId} is not in the saved copy plan on this computer`);
    if (offer.maxSpoolBytes > plan.maxSpoolBytes) return conflict(`dataset=${offer.scope.datasetId} exceeds the saved size limit`);
    return { scope: offer.scope, summary: offer.summary };
  });
  const actual = assembleCheckpointSet({
    scope: set.scope, homeioDatabaseDatasetId: database.datasetId,
    expectedDatasets: datasets.map(({ datasetId, kind, consistency }) => ({ datasetId, kind, consistency })),
    manifests,
  });
  if (actual.digest !== set.digest || actual.datasets !== set.datasets ||
      actual.entries !== set.entries || actual.files !== set.files ||
      actual.bytes !== set.bytes || actual.largestFile !== set.largestFile) {
    conflict("the offered folders do not add up to the signed copy summary");
  }
}
