"use client";

import { useState } from "react";
import type { MigrationArchitecture, MigrationReadiness } from "@/lib/shared/contracts/migration-readiness";
import { Card, SECONDARY_BUTTON } from "@/modules/settings/components/settings-parts";
import { formatSize } from "@/modules/settings/components/settings-model";

export function MigrationReadinessCard() {
  const [target, setTarget] = useState<MigrationArchitecture>("amd64");
  const [report, setReport] = useState<MigrationReadiness | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  async function check() {
    setLoading(true);
    setError(false);
    setReport(null);
    try {
      const response = await fetch(`/api/v1/system/migration-readiness?target=${target}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not generate report");
      setReport(((await response.json()) as { data: MigrationReadiness }).data);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  function download() {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "homeio-migration-readiness.json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <Card title="Migration readiness" wide>
      <p className="text-sm text-fg-2">Check source inventory before moving to a different server. Nothing is transferred or changed.</p>
      <div className="flex flex-wrap items-center gap-2 py-2">
        <label className="text-sm">Target architecture <select className="rounded-md border border-line bg-surface p-1" value={target} disabled={loading}
          onChange={(event) => { setTarget(event.target.value as MigrationArchitecture); setReport(null); }}>
          <option value="amd64">x86-64 (amd64)</option>
          <option value="arm64">ARM64</option>
        </select></label>
        <button type="button" className={SECONDARY_BUTTON} disabled={loading} onClick={() => void check()}>{loading ? "Checking…" : "Check readiness"}</button>
      </div>
      {error ? <p role="alert">Could not generate migration readiness report.</p> : null}
      {report ? (
        <div className="space-y-2 text-sm">
          <p>Source architecture: {report.sourceArchitecture} · {report.apps.length} installed apps</p>
          <p>Source managed app storage free: {report.appDataFreeBytes === null ? "Unknown" : formatSize(report.appDataFreeBytes)}</p>
          <p>Latest full backup: {report.latestBackup ? `${new Date(report.latestBackup.createdAt).toLocaleString()} · ${formatSize(report.latestBackup.sizeBytes)}${report.latestBackup.databaseIncluded ? "" : " · database not included"}` : report.backupInventoryAvailable ? "None found" : "Could not read inventory"}</p>
          <ul className="divide-y divide-line">
            {report.apps.map((app) => (
              <li className="py-2" key={app.appId}>
                <strong>{app.appId}</strong>
                <p>Compose: {app.composeAvailable ? "Found" : "Missing or unreadable"} · Managed data folder: {app.managedDataDirectoryPresent ? "Found" : "Not found"}</p>
                <p>Declared platform: {app.platformCheck === "matches" ? "Matches target" : app.platformCheck === "mismatch" ? "Mismatch — review" : "Unknown — verify image compatibility"}</p>
                {app.externalStorageReview ? <p>Review mounted data and external configuration separately.</p> : null}
              </li>
            ))}
          </ul>
          <p className="text-xs text-fg-2">Verify target disk capacity, image support and actual backup coverage separately. User files, external mounts and databases may need separate copies. This does not verify restoreability.</p>
          <button type="button" className={SECONDARY_BUTTON} onClick={download}>Download inventory JSON</button>
          <p className="text-xs text-fg-2">Contains app IDs and storage/backup metadata; review before sharing. No credentials, Compose YAML or absolute paths are included.</p>
        </div>
      ) : null}
    </Card>
  );
}
