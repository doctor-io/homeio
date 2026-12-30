"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "@/lib/shared/query-keys";
import type { AppDependencies } from "@/lib/shared/contracts/app-dependencies";

export function AppDependenciesCard({ appId }: { appId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="mt-3 rounded-lg border border-glass-border p-3 text-xs" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">Service dependencies</summary>
      {open ? <DependencyContent appId={appId} /> : null}
    </details>
  );
}

function DependencyContent({ appId }: { appId: string }) {
  const query = useQuery({
    queryKey: queryKeys.appDependencies(appId),
    refetchInterval: 30_000,
    queryFn: async (): Promise<AppDependencies> => {
      const response = await fetch(`/api/v1/apps/${encodeURIComponent(appId)}/dependencies`, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not read app dependencies");
      return ((await response.json()) as { data: AppDependencies }).data;
    },
  });
  return (
    <div className="space-y-2 pt-2">
          <p className="text-muted-foreground">Declared Compose services, not external service discovery. No containers are changed.</p>
          {query.isPending ? <p role="status">Loading dependencies…</p> : null}
          {query.isError ? <p role="alert">Could not load dependencies.</p> : null}
          {query.data?.runtimeAvailable === false ? <p role="status">Docker state unavailable or ambiguous.</p> : null}
          {query.data?.incompleteDefinition ? <p>Some dependencies may come from additional Compose settings not shown here.</p> : null}
          {query.data?.services.map((service) => (
            <div key={service.name} className="rounded-lg border border-glass-border p-2">
              <div className="flex justify-between gap-2"><strong>{service.name}</strong><span>{service.status.replaceAll("_", " ")}</span></div>
              <p className="text-muted-foreground">Networks: {service.networks.join(", ") || "None declared"} · {service.mountCount} declared mounts</p>
              {service.dependencies.length ? (
                <ul className="mt-1 space-y-1">
                  {service.dependencies.map((dep) => {
                    const target = query.data?.services.find((item) => item.name === dep.service);
                    return <li key={dep.service}>Depends on <strong>{dep.service}</strong> · {target?.status.replaceAll("_", " ") ?? "not in this file"}{dep.condition ? ` · ${dep.condition.replaceAll("_", " ")}` : ""}{dep.optional ? " · optional" : ""}</li>;
                  })}
                </ul>
              ) : <p className="text-muted-foreground">No declared dependencies</p>}
            </div>
          ))}
    </div>
  );
}
