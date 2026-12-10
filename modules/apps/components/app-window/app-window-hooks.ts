"use client";

import type { ContainerStats, DockerStatsResponse } from "@/lib/shared/contracts/docker";
import { useEffect, useRef, useState } from "react";

const STATS_POLL_MS = 3_000;
const STATS_POINTS = 30;
const LOG_LINES = 400;

export type AppStatsSample = { at: number; cpu: number; memoryUsed: number; memoryLimit: number; network: number };

/** The containers of one app: its own container name, or the compose project's prefix. */
export function belongsToApp(container: Pick<ContainerStats, "name">, app: { containerName: string | null; stackName: string | null }) {
  const name = container.name.replace(/^\//, "");
  if (app.containerName && name === app.containerName) return true;
  if (!app.stackName) return false;
  return name.startsWith(`${app.stackName}-`) || name.startsWith(`${app.stackName}_`);
}

/**
 * CPU, memory and network of one app, sampled every few seconds while the
 * window shows them. Polled rather than streamed: the desktop already holds
 * several event streams and plain HTTP/1.1 allows six per host.
 */
export function useAppStats(app: { containerName: string | null; stackName: string | null }, enabled: boolean) {
  const [samples, setSamples] = useState<AppStatsSample[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const previousRef = useRef<{ at: number; bytes: number } | null>(null);
  const { containerName, stackName } = app;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function poll() {
      try {
        const response = await fetch("/api/v1/docker/stats", { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const json = (await response.json()) as DockerStatsResponse;
        if (cancelled) return;
        const mine = json.data.containers.filter((container) => belongsToApp(container, { containerName, stackName }));
        setAvailable(json.data.daemonAvailable && mine.length > 0);
        if (mine.length > 0) {
          const at = Date.now();
          const bytes = mine.reduce((sum, container) => sum + container.networkRx + container.networkTx, 0);
          const previous = previousRef.current;
          const network = previous && at > previous.at ? Math.max(0, (bytes - previous.bytes) / ((at - previous.at) / 1000)) : 0;
          previousRef.current = { at, bytes };
          const sample: AppStatsSample = {
            at,
            cpu: mine.reduce((sum, container) => sum + container.cpuPercent, 0),
            memoryUsed: mine.reduce((sum, container) => sum + container.memoryUsed, 0),
            memoryLimit: Math.max(...mine.map((container) => container.memoryLimit)),
            network,
          };
          setSamples((current) => [...current, sample].slice(-STATS_POINTS));
        }
      } catch {
        if (!cancelled) setAvailable(false);
      } finally {
        if (!cancelled) timer = setTimeout(poll, STATS_POLL_MS);
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [enabled, containerName, stackName]);

  return { samples, available };
}

export type AppLogLine = { id: number; time: string; stream: "stdout" | "stderr"; message: string };

/**
 * The live log of an app's main container, kept to the last few hundred lines.
 * Starts empty once: the component using it is keyed by app and container, and
 * Reconnect remounts it too.
 */
export function useAppLogs(appId: string, containerName: string | null, enabled: boolean) {
  const [lines, setLines] = useState<AppLogLine[]>([]);
  const [state, setState] = useState<"connecting" | "live" | "ended" | "error">("connecting");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !containerName) return;
    let counter = 0;
    const source = new EventSource(
      `/api/v1/apps/${encodeURIComponent(appId)}/logs/stream?container=${encodeURIComponent(containerName)}`,
    );
    source.addEventListener("log.line", (event) => {
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as {
          timestamp: string;
          stream: "stdout" | "stderr";
          message: string;
        };
        const parsed = new Date(data.timestamp);
        const time = Number.isNaN(parsed.getTime())
          ? ""
          : parsed.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3, hour12: false });
        setState("live");
        setLines((current) => [...current, { id: (counter += 1), time, stream: data.stream, message: data.message }].slice(-LOG_LINES));
      } catch {
        // A line that isn't JSON is skipped; the next one still shows.
      }
    });
    source.addEventListener("log.end", () => {
      setState("ended");
      source.close();
    });
    source.addEventListener("log.error", (event) => {
      try {
        setError((JSON.parse((event as MessageEvent<string>).data) as { message: string }).message);
      } catch {
        setError("The log stopped.");
      }
      setState("error");
      source.close();
    });
    source.onerror = () => {
      setError("Lost the connection to the log.");
      setState("error");
      source.close();
    };
    return () => source.close();
  }, [appId, containerName, enabled]);

  return { lines, state, error };
}
