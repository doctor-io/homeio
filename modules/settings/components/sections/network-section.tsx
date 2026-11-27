"use client";

import { useState } from "react";
import { ServiceDialog, type Service } from "@/modules/settings/components/sections/integrations-section";
import { DomainDialog, useDomains, useRemoveDomain } from "@/modules/settings/components/sections/domain-dialog";
import { FixedAddressDialog, useAddress } from "@/modules/settings/components/sections/fixed-address-dialog";
import { RemoteAccessDialog, useRemoteAccess } from "@/modules/settings/components/sections/remote-access-dialog";
import { useTunnelExposures } from "@/modules/apps/components/app-window/app-access";
import { linkSpeed } from "@/modules/system/components/monitor/monitor-network";
import { useNetworkOverview } from "@/modules/system/hooks/useNetworkOverview";
import { useTailscaleStatus, useTunnelState } from "@/modules/system/hooks/useQuickStatus";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";
import {
  Card,
  CardGrid,
  Chip,
  Gallery,
  GalleryItem,
  Hero,
  NetworkPath,
  Notice,
  Row,
  RowButton,
  RowValue,
} from "@/modules/settings/components/settings-parts";
import type { SettingsBackend } from "@/modules/settings/components/settings-model";

function mbps(value: number | null | undefined) {
  if (value === null || value === undefined) return "—";
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} Mbps`;
}

export function NetworkSection({
  backend,
  twoFactorOn,
  onOpenUsers,
}: {
  backend: SettingsBackend;
  twoFactorOn: boolean;
  onOpenUsers: () => void;
}) {
  const overview = useNetworkOverview(true);
  const tailscale = useTailscaleStatus();
  const tunnel = useTunnelState();
  const tunnelReady = tunnel.enabled && tunnel.running;
  const exposures = useTunnelExposures(tunnelReady);
  const { data: metrics } = useSystemMetrics();
  const address = useAddress();
  const domains = useDomains();
  const removeDomain = useRemoveDomain();
  const [domainOpen, setDomainOpen] = useState(false);
  const [service, setService] = useState<Service | null>(null);
  const [addressDialog, setAddressDialog] = useState<"fixed" | "auto" | null>(null);
  const remote = useRemoteAccess().data;
  const [remoteOpen, setRemoteOpen] = useState(false);

  const data = overview.data;
  const main = data?.interfaces.find((iface) => iface.isDefault) ?? data?.interfaces.find((iface) => iface.up && iface.ip4) ?? null;
  const connected = Boolean(main?.ip4) || backend.network.connected;
  const wired = main?.kind === "wired";
  const kind = main?.kind === "wireless" ? "Wi-Fi" : main?.kind === "vpn" ? "VPN" : "Wired";
  const speed = main?.speedMbps ? linkSpeed(main.speedMbps) : null;
  const tailnet = tailscale.data?.connected ? (tailscale.data.dnsName?.replace(/\.$/, "") ?? null) : null;
  const publicCount = (exposures.data ?? []).filter((entry) => entry.exposed).length;
  const hostname = backend.general.hostname;
  const dns = data?.dnsServers ?? [];
  const download = metrics?.wifi.downloadMbps ?? main?.downloadMbps ?? null;

  const how = !connected
    ? "No network address yet"
    : [
        wired ? `Wired${speed ? ` at ${speed}` : ""}` : main?.kind === "wireless" ? `On Wi-Fi${backend.network.ssid !== "--" ? ` ${backend.network.ssid}` : ""}` : "Connected",
        tailnet ? "reachable from anywhere through Tailscale" : tunnelReady ? "reachable from the internet through Cloudflare Tunnel" : "reachable on the home network",
      ].join(", ");

  return (
    <>
      {data?.inContainer ? (
        <Notice>Homeio runs in Docker, so these are the container’s interfaces, gateway and DNS, not the server’s.</Notice>
      ) : null}
      <Hero
        label="Network"
        title={connected ? "Connected" : "Offline"}
        sub={how}
        chips={[
          ...(main?.ip4 ? [{ text: `${main.iface} · ${main.ip4}`, tone: "ok" as const }] : [{ text: "No address", tone: "bad" as const }]),
          ...(tailnet ? [{ text: "Tailscale connected", tone: "info" as const }] : []),
        ]}
        aside={
          <NetworkPath
            steps={[
              { icon: "language", label: "Internet", sub: `↓ ${mbps(download)}` },
              { icon: "router", label: "Router", sub: data?.gateway ?? "—" },
              { icon: "homeio-box", label: hostname, sub: main?.ip4 ?? "—" },
            ]}
          />
        }
      />
      <CardGrid>
        <Card title="This connection">
          <Row icon="network" label={main?.iface ?? "No interface"}>
            {main ? (
              <Chip tone={main.up === false ? "off" : "ok"}>
                {main.up === false ? "Down" : `${kind}${speed ? ` · ${speed}` : ""}`}
              </Chip>
            ) : null}
          </Row>
          <Row icon="router" label="Address" hint={main?.ip4 ? (main.dhcp ? `${main.ip4} · given by the router` : `${main.ip4} · fixed on this server`) : "None yet"}>
            {address.data ? (
              <RowButton onClick={() => setAddressDialog(address.data!.method === "manual" ? "auto" : "fixed")}>
                {address.data.method === "manual" ? "Let the router choose" : "Make it fixed"}
              </RowButton>
            ) : (
              <RowValue>{main?.dhcp ? "Automatic" : main?.ip4 ? "Fixed" : "—"}</RowValue>
            )}
          </Row>
          <Row icon="secret-key" label="DNS" hint={dns.length > 1 ? `Then ${dns.slice(1).join(", ")}` : dns.length === 1 ? "One server" : "None found"}>
            <RowValue>{dns[0] ?? "—"}</RowValue>
          </Row>
        </Card>
        {/* Wide: the gallery counts its columns on the whole settings width, so a half card squeezed three tiles. */}
        <Card title="Reach it from anywhere" wide>
          <Gallery cols={3}>
            <GalleryItem
              icon="tailscale"
              title="Tailscale"
              sub={tailnet ?? (tailscale.data?.installed ? "Installed, not signed in" : "Private access from your devices")}
              chip={tailnet ? "Connected" : "Not set up"}
              tone={tailnet ? "ok" : "off"}
              action={{ label: tailnet ? "Manage" : "Set up", onClick: () => setService("tailscale") }}
            />
            <GalleryItem
              icon="public-access"
              title="Cloudflare Tunnel"
              sub={
                tunnelReady
                  ? `${publicCount} public ${publicCount === 1 ? "address" : "addresses"}`
                  : tunnel.enabled
                    ? "Not running"
                    : "Public addresses for chosen apps"
              }
              chip={tunnelReady ? "Running" : tunnel.enabled ? "Stopped" : "Not set up"}
              tone={tunnelReady ? "ok" : tunnel.enabled ? "warn" : "off"}
              action={{ label: tunnel.enabled ? "Addresses" : "Set up", onClick: () => setService("tunnel") }}
            />
            <GalleryItem
              icon="language"
              title="Remote access"
              sub={remote?.domain ?? "Your own address at homeio.me"}
              chip={!remote?.enabled ? "Beta" : remote.connected ? "Connected" : "Not connected"}
              tone={!remote?.enabled ? "info" : remote.connected ? "ok" : "bad"}
              action={{ label: remote?.enabled ? "Manage" : "Turn on", onClick: () => setRemoteOpen(true) }}
            />
          </Gallery>
        </Card>
        <Card title="Domains and certificates" wide>
          {(domains.data?.domains ?? []).map((entry) => {
            const days = entry.expiresAt ? Math.max(0, Math.round((Date.parse(entry.expiresAt) - Date.now()) / 86_400_000)) : null;
            return (
              <Row
                key={entry.domain}
                icon="backup-code"
                label={entry.domain}
                hint={entry.status === "failed" ? entry.error ?? "Failed" : entry.status === "working" ? `${entry.step}…` : entry.target === "internet" ? "Through the Cloudflare Tunnel" : "HTTPS renewed for you"}
              >
                <Chip tone={entry.status === "ok" ? "ok" : entry.status === "working" ? "info" : "bad"}>
                  {entry.status === "ok" ? (days === null ? "Public" : `Valid · ${days} days`) : entry.status === "working" ? "Setting up" : "Failed"}
                </Chip>
                <RowButton disabled={removeDomain.isPending || entry.status === "working"} onClick={() => removeDomain.mutate(entry.domain)}>
                  Remove
                </RowButton>
              </Row>
            );
          })}
          <Row icon="language" label="Add a domain" hint="Certificate issued automatically">
            <RowButton tone="primary" disabled={!domains.data} onClick={() => setDomainOpen(true)}>
              Add
            </RowButton>
          </Row>
        </Card>
      </CardGrid>
      {domainOpen && domains.data ? <DomainDialog state={domains.data} address={main?.ip4?.split("/")[0] ?? null} onOpenChange={setDomainOpen} /> : null}
      {addressDialog && address.data ? <FixedAddressDialog saved={address.data} fixed={addressDialog === "fixed"} onOpenChange={(open) => !open && setAddressDialog(null)} /> : null}
      <ServiceDialog open={service} onClose={() => setService(null)} />
      {remoteOpen ? (
        <RemoteAccessDialog
          twoFactorOn={twoFactorOn}
          onOpenChange={setRemoteOpen}
          onTurnOnTwoFactor={() => (setRemoteOpen(false), onOpenUsers())}
          onSetUpTailscale={() => (setRemoteOpen(false), setService("tailscale"))}
        />
      ) : null}
    </>
  );
}
