import "server-only";

import { logServerAction } from "@/lib/server/logging/logger";
import { refreshStoreCatalogSource } from "@/lib/server/modules/store/catalog";
import { OFFICIAL_STORE_SOURCE_ID } from "@/lib/server/modules/store/catalog-config";

/**
 * An app's update shows up when the store's compose names a newer tag, so a
 * store that is only fetched by hand never tells anyone. Only the official
 * source: a fetch of the git checkout is cheap, while a zip source would
 * download its whole archive every time.
 */
const SYNC_INTERVAL_MS = 6 * 60 * 60_000;
/** Let the server settle (and the network come up) before the first fetch. */
const FIRST_SYNC_DELAY_MS = 2 * 60_000;

let started = false;

export async function syncOfficialCatalog() {
  try {
    await refreshStoreCatalogSource(OFFICIAL_STORE_SOURCE_ID);
  } catch (error) {
    // Offline is normal for a home server. The checkout on disk keeps serving.
    logServerAction({
      level: "warn",
      layer: "service",
      action: "store.catalog.sync",
      status: "error",
      message: "Could not refresh the official store, keeping the copy on disk",
      error,
    });
  }
}

export function startStoreCatalogSync() {
  if (started) return;
  started = true;

  setTimeout(() => void syncOfficialCatalog(), FIRST_SYNC_DELAY_MS).unref();
  setInterval(() => void syncOfficialCatalog(), SYNC_INTERVAL_MS).unref();
}
