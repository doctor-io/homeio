"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import { queryKeys } from "@/lib/shared/query-keys";
import type { AppBackup } from "@/lib/shared/contracts/app-backup";
import { Card, SECONDARY_BUTTON } from "@/modules/settings/components/settings-parts";
import { formatSize } from "@/modules/settings/components/settings-model";

export function AppBackupCard() {
  const [open, setOpen] = useState(false);
  return (
    <Card title="Individual app backups" wide>
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer text-sm font-semibold">Choose an app to back up</summary>
        {open ? <AppBackupContent /> : null}
      </details>
    </Card>
  );
}

function AppBackupContent() {
  const apps = useInstalledApps();
  const [appId, setAppId] = useState("");
  const client = useQueryClient();
  const endpoint = `/api/v1/apps/${encodeURIComponent(appId)}/backups`;
  const backups = useQuery({
    queryKey: queryKeys.appBackups(appId),
    enabled: Boolean(appId),
    queryFn: async (): Promise<AppBackup[]> => {
      const response = await fetch(endpoint, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load app backups");
      return ((await response.json()) as { data: AppBackup[] }).data;
    },
  });
  const create = useMutation({
    mutationFn: async () => {
      const response = await fetch(endpoint, { method: "POST" });
      const payload = await response.json() as { data?: AppBackup; error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Could not create backup");
      return payload.data;
    },
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.appBackups(appId) }),
  });
  const selected = apps.data?.find((app) => app.id === appId);
  return (
    <div className="space-y-2 py-2 text-sm">
      <p>Native Linux only. Stop the entire app first. Saves its Compose YAML, .env and supported isolated managed data; external and shared mounts or Docker volumes are refused.</p>
      <p className="text-fg-2">Manual archives are separate from full backups and their retention schedule. They may contain secrets; store them securely. Manual recovery only; no automatic app restore.</p>
      <label className="flex items-center gap-2">Application
        <select value={appId} disabled={create.isPending} className="rounded border border-line bg-surface p-1"
          onChange={(event) => { setAppId(event.target.value); create.reset(); }}>
          <option value="">Select app</option>
          {apps.data?.map((app) => <option key={app.id} value={app.id}>{app.name}</option>)}
        </select>
      </label>
      {apps.isError ? <p role="alert">Could not load installed apps.</p> : null}
      <button type="button" className={SECONDARY_BUTTON} disabled={!selected || selected.status !== "stopped" || create.isPending} onClick={() => create.mutate()}>
        {create.isPending ? "Creating backup…" : "Back up stopped app"}
      </button>
      {selected && selected.status !== "stopped" ? <p>Stop the app before starting its backup.</p> : null}
      {create.isError ? <p role="alert">{create.error.message}</p> : null}
      {create.isSuccess ? <p role="status">Backup created and gzip integrity checked.</p> : null}
      {backups.isError ? <p role="alert">Could not load app backups.</p> : null}
      {backups.data?.map((backup) => (
        <div key={backup.id} className="flex flex-wrap justify-between gap-2 border-t border-line pt-2">
          <span>{new Date(backup.createdAt).toLocaleString()} · {formatSize(backup.sizeBytes)}</span>
          <a className="font-semibold text-link" href={`${endpoint}/${backup.id}`} download>Download</a>
        </div>
      ))}
    </div>
  );
}
