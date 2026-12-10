"use client";

import { StatusChip } from "@/components/ui/status-chip";
import { seriesStats } from "@/lib/client/metrics-history";
import type { NetworkInterfaceOverview } from "@/lib/shared/contracts/network";
import type { MetricsHistoryPoint, MetricsHistoryRange, SystemMetricsSnapshot } from "@/lib/shared/contracts/system";
import { cn } from "@/lib/utils";
import { TimeChart } from "@/modules/system/components/monitor/monitor-chart";
import type { MonitorRow } from "@/modules/system/components/monitor/monitor-model";
import type { ChartFrame } from "@/modules/system/components/monitor/monitor-overview";
import { CARD, rangeLabel } from "@/modules/system/components/monitor/monitor-parts";
import { useNetworkOverview } from "@/modules/system/hooks/useNetworkOverview";
import { useTailscaleStatus } from "@/modules/system/hooks/useQuickStatus";

function mbps(value: number | null | undefined) {
  if (value === null || value === undefined) return "—";
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} Mbps`;
}

/** 1000 → "1 Gb/s", 2500 → "2.5 Gb/s", 338.55 → "339 Mb/s". */
export function linkSpeed(mbps: number) {
  return mbps >= 1000 ? `${Number((mbps / 1000).toFixed(1))} Gb/s` : `${Math.round(mbps)} Mb/s`;
}

function gigabytes(bytes: number | null) {
  if (bytes === null) return "—";
  return bytes >= 1e9 ? `${Math.round(bytes / 1e9)} GB` : `${Math.round(bytes / 1e6)} MB`;
}

/**
 * Worth a card: up with an address, or carrying the default route. VPN
 * tunnels such as tailscale0 report their state as unknown, so anything not
 * known to be down counts when it has an address; a Wi-Fi card that is down
 * still shows, dimmed, as on the canvas.
 */
export function interfacesToShow(interfaces: NetworkInterfaceOverview[]) {
  return interfaces.filter(
    (iface) =>
      iface.isDefault ||
      iface.kind === "wireless" ||
      (iface.up !== false && (iface.ip4 !== null || (iface.ip6 !== null && !iface.ip6.toLowerCase().startsWith("fe80")))),
  );
}

function InterfaceCard({
  iface,
  tailnetName,
  wifiName,
}: {
  iface: NetworkInterfaceOverview;
  tailnetName: string | null;
  wifiName: string | null;
}) {
  const down = iface.up === false || (iface.kind === "wireless" && !iface.ip4);
  const kind =
    iface.kind === "wired" ? "Wired" : iface.kind === "wireless" ? "Wi-Fi" : iface.kind === "vpn" ? "VPN" : "Other";
  const state = down
    ? { tone: "neutral" as const, label: "Down" }
    : iface.kind === "vpn"
      ? { tone: "info" as const, label: "Connected" }
      : { tone: "ok" as const, label: iface.speedMbps ? `Up · ${linkSpeed(iface.speedMbps)}` : "Up" };
  const rows = [
    { k: "IPv4", v: iface.ip4 ?? "—" },
    iface.kind === "vpn" && tailnetName ? { k: "Name", v: tailnetName } : { k: "MAC", v: iface.mac ?? "—" },
    iface.kind === "wireless"
      ? { k: "Network", v: wifiName ?? "—" }
      : { k: "Since boot", v: `↓ ${gigabytes(iface.rxBytes)} ↑ ${gigabytes(iface.txBytes)}` },
  ];

  return (
    <article aria-label={iface.iface} className={cn(CARD, "flex min-w-0 flex-col gap-2.5 px-[18px] py-4", down && "opacity-70")}>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[17px] font-extrabold">{iface.iface}</span>
        <StatusChip tone={state.tone} className="h-[26px] px-2.5 text-xs">
          {state.label}
        </StatusChip>
      </div>
      <span className="text-[13px] font-bold text-fg-2">
        {kind}
        {iface.isDefault ? " · default route" : ""}
        {iface.kind === "vpn" && tailnetName ? " · Tailscale" : ""}
      </span>
      {rows.map((row) => (
        <div key={row.k} className="flex justify-between gap-3 text-sm">
          <span className="font-semibold text-fg-2">{row.k}</span>
          <span className="min-w-0 truncate text-right font-bold">{row.v}</span>
        </div>
      ))}
    </article>
  );
}

export function MonitorNetwork({
  metrics,
  livePoint,
  chart,
  range,
  rows,
}: {
  metrics: SystemMetricsSnapshot | null;
  livePoint: MetricsHistoryPoint | null;
  chart: ChartFrame;
  range: MetricsHistoryRange;
  rows: { apps: MonitorRow[]; containers: MonitorRow[] };
}) {
  const network = useNetworkOverview(true);
  const tailscale = useTailscaleStatus();
  const download = seriesStats(chart.points, "downloadMbps");
  const upload = seriesStats(chart.points, "uploadMbps");
  const interfaces = interfacesToShow(network.data?.interfaces ?? []);
  const defaultInterface = network.data?.interfaces.find((iface) => iface.isDefault) ?? null;
  const dns = network.data?.dnsServers ?? [];
  const tailnetName = tailscale.data?.connected ? (tailscale.data.dnsName?.replace(/\.$/, "") ?? null) : null;
  const wifiName = metrics?.wifi.connected ? metrics.wifi.ssid : null;

  // Every published port, named after the app that owns it.
  const appByPort = new Map<number, string>();
  for (const row of rows.apps) for (const port of row.ports) appByPort.set(port, row.name);
  const ports = new Map<number, string>();
  if (typeof window !== "undefined") {
    const own = Number(window.location.port) || (window.location.protocol === "https:" ? 443 : 80);
    ports.set(own, "Homeio");
  }
  for (const row of rows.containers) for (const port of row.ports) if (!ports.has(port)) ports.set(port, appByPort.get(port) ?? row.name);
  const scope = tailnetName ? "LAN and tailnet" : "LAN";

  const cards = [
    { k: "Download", v: mbps(livePoint?.downloadMbps), sub: download.peak !== null ? `peak ${mbps(download.peak)}` : "—" },
    { k: "Upload", v: mbps(livePoint?.uploadMbps), sub: upload.peak !== null ? `peak ${mbps(upload.peak)}` : "—" },
    { k: "Gateway", v: network.data?.gateway ?? "—", sub: defaultInterface ? `via ${defaultInterface.iface}` : "No default route" },
    { k: "DNS", v: dns[0] ?? "—", sub: dns.length > 1 ? `+ ${dns.slice(1).join(", ")}` : dns.length === 1 ? "1 server" : "None found" },
  ];

  return (
    <>
      <h1 className="shrink-0 text-[32px] leading-tight font-extrabold tracking-[-0.02em]">Network</h1>
      <div className="grid shrink-0 grid-cols-2 gap-3 @4xl/monitor:grid-cols-4">
        {cards.map((card) => (
          <div key={card.k} className={cn(CARD, "flex min-w-0 flex-col gap-1 px-[18px] py-4")}>
            <span className="text-sm font-bold text-fg-2">{card.k}</span>
            <span className="truncate text-[26px] font-extrabold tracking-[-0.02em] tabular-nums">{card.v}</span>
            <span className="truncate text-[13px] font-semibold text-fg-2">{card.sub}</span>
          </div>
        ))}
      </div>
      {network.data?.inContainer ? (
        <p className="rounded-2xl bg-warn-soft px-4 py-3 text-sm font-semibold text-warn-ink">
          Homeio runs in Docker, so these are the container’s interfaces, gateway and DNS, not the server’s.
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col gap-3 @4xl/monitor:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <span className="text-base font-extrabold">Interfaces</span>
          {network.isLoading ? (
            <p className="text-sm font-semibold text-fg-2">Reading the interfaces…</p>
          ) : interfaces.length === 0 ? (
            <p className="text-sm font-semibold text-fg-2">No active network interface.</p>
          ) : (
            <div className="grid grid-cols-1 gap-3 @2xl/monitor:grid-cols-2 @5xl/monitor:grid-cols-3">
              {interfaces.map((iface) => (
                <InterfaceCard key={iface.iface} iface={iface} tailnetName={tailnetName} wifiName={wifiName} />
              ))}
            </div>
          )}
          <span className="mt-1 text-base font-extrabold">Throughput · {rangeLabel(range)}</span>
          <div className={cn(CARD, "flex min-h-[180px] flex-1 flex-col px-[18px] py-4")}>
            <TimeChart
              {...chart}
              height={160}
              label="Download and upload over time"
              className="min-h-0 flex-1 text-fg"
              lines={[
                { key: "downloadMbps", label: "Download", stroke: "#16A34A", fill: "rgba(22,163,74,0.14)" },
                { key: "uploadMbps", label: "Upload", stroke: "#1A66E0" },
              ]}
            />
            <span className="flex gap-4 pt-2 text-xs font-bold text-fg-2">
              <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#16A34A]" />Download</span>
              <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#1A66E0]" />Upload</span>
            </span>
          </div>
        </div>
        <article aria-label="Open to the network" className={cn(CARD, "flex w-full shrink-0 flex-col gap-1 px-5 py-[18px] @4xl/monitor:w-[360px]")}>
          <span className="mb-1.5 text-base font-extrabold">Open to the network</span>
          {[...ports.entries()].map(([port, who]) => (
            <div key={port} className="flex min-h-[46px] items-center gap-3 border-t border-line">
              <span className="w-[58px] text-sm font-extrabold tabular-nums">{port}</span>
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{who}</span>
              <span className="text-xs font-extrabold text-fg-2">{scope}</span>
            </div>
          ))}
        </article>
      </div>
    </>
  );
}
