import "server-only";

import { randomUUID } from "node:crypto";
import path from "node:path";
import { serverEnv } from "@/lib/server/env";
import { scanStorage, StorageAnalysisError, validAnalysisPath } from "./storage-analysis-scan";
import type { StorageAnalysisJob, StorageAnalysisResult } from "@/lib/shared/contracts/storage-analysis";

type Scan = (path: string[], signal: AbortSignal, onProgress: (entries: number) => void) => Promise<StorageAnalysisResult>;
const active = (job: StorageAnalysisJob) => job.status === "running" || job.status === "cancelling";

export function createStorageAnalysisJobs(scan: Scan, ttlMs = 5 * 60_000) {
  let record: { owner: string; controller: AbortController; job: StorageAnalysisJob; expires: number } | null = null;
  const expire = () => {
    if (record && !active(record.job) && Date.now() >= record.expires) record = null;
  };

  return {
    get(owner: string): StorageAnalysisJob | null {
      expire();
      return record?.owner === owner ? { ...record.job } : null;
    },
    start(owner: string, parts: string[]): StorageAnalysisJob {
      expire();
      if (!validAnalysisPath(parts)) throw new StorageAnalysisError("Invalid folder.", 400, "invalid_folder");
      if (record && active(record.job)) throw new StorageAnalysisError("A storage scan is already running.", 409, "scan_running");
      const controller = new AbortController();
      const job: StorageAnalysisJob = {
        id: randomUUID(), path: [...parts], status: "running", entriesScanned: 0, result: null,
      };
      const next = { owner, controller, job, expires: Infinity };
      record = next;
      void Promise.resolve().then(() => scan(job.path, controller.signal, (entries) => {
        job.entriesScanned = entries;
      })).then((result) => {
        if (controller.signal.aborted) job.status = "cancelled";
        else {
          job.result = result;
          job.status = "completed";
        }
      }).catch((error: unknown) => {
        if (controller.signal.aborted) job.status = "cancelled";
        else {
          job.status = "failed";
          job.error = error instanceof StorageAnalysisError ? error.message : "Unable to scan this folder.";
        }
      }).finally(() => {
        next.expires = Date.now() + ttlMs;
      });
      return { ...job };
    },
    cancel(owner: string, id: string): StorageAnalysisJob {
      expire();
      if (!record || record.owner !== owner || record.job.id !== id) {
        throw new StorageAnalysisError("Scan not found.", 404, "scan_not_found");
      }
      if (active(record.job)) {
        record.job.status = "cancelling";
        record.controller.abort();
      }
      return { ...record.job };
    },
  };
}

const globalJobs = globalThis as typeof globalThis & {
  homeioStorageAnalysisJobs?: ReturnType<typeof createStorageAnalysisJobs>;
};
export const storageAnalysisJobs = globalJobs.homeioStorageAnalysisJobs ??= createStorageAnalysisJobs(
  (parts, signal, onProgress) => scanStorage(path.resolve(serverEnv.FILES_ROOT), parts, { signal, onProgress }),
);
