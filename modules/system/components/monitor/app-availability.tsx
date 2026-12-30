"use client";

import { useAppAvailability } from "@/modules/system/hooks/useAppAvailability";

export function AppAvailabilitySummary({ appId }: { appId: string }) {
  const query = useAppAvailability(appId);
  const data = query.data;
  const known = (data?.runningSamples ?? 0) + (data?.unavailableSamples ?? 0);
  return (
    <section className="space-y-1 border-t border-line pt-2.5 text-sm">
      <div className="flex justify-between gap-2 font-bold">
        <span>Observed availability (24h)</span>
        <span>{known && data ? `${(100 * data.runningSamples / known).toFixed(1)}%` : "—"}</span>
      </div>
      {query.isError ? <p role="alert" className="text-danger-ink">Could not load history.</p> : null}
      {query.isPending ? <p className="text-fg-2">Loading…</p> : null}
      {data ? (
        <p className="text-xs text-fg-2">{data.runningSamples} running, {data.unavailableSamples} not running or unhealthy, {data.unknownSamples} unknown samples.</p>
      ) : null}
      {data?.lastSampleAt ? (
        <p className="text-xs text-fg-2">Last sample: <time dateTime={data.lastSampleAt}>{new Date(data.lastSampleAt).toLocaleString()}</time></p>
      ) : null}
      <p className="text-xs text-fg-2">One sample per minute while Homeio runs. Deliberate stops count; unknown and missing samples do not. Docker state only, not web reachability. Resets on Homeio restart.</p>
    </section>
  );
}
