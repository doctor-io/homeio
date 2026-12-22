"use client";

import { useState } from "react";
import { TailscaleDialog, TunnelDialog } from "@/modules/settings/components/sections/network-dialogs";
import { FixedAddressDialog, useAddress } from "@/modules/settings/components/sections/fixed-address-dialog";
import { RemoteAccessDialog } from "@/modules/settings/components/sections/remote-access-dialog";
import { isRemoteAccessPaused } from "@/lib/shared/contracts/remote-access";
import { useRemoteAccess } from "@/modules/settings/hooks/useRemoteAccess";
import { VpnDialog, useVpn } from "@/modules/settings/components/sections/vpn-dialog";
import { useCurrentUser } from "@/hooks/useCurrentUser";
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
  const [service, setService] = useState<"tailscale" | "tunnel" | null>(null);
  const [addressDialog, setAddressDialog] = useState<"fixed" | "auto" | null>(null);
  const remote = useRemoteAccess().data;
  const isDemoMode = useCurrentUser().data?.isDemoMode;
  const [remoteOpen, setRemoteOpen] = useState(false);
  const vpn = useVpn().data;
  const [vpnOpen, setVpnOpen] = useState(false);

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
          <Gallery cols={2}>
            {isDemoMode ? null : (
              <GalleryItem
                icon="language"
                title="Remote access"
                sub={remote?.domain ?? "Your own address at homeio.me"}
                chip={!remote?.enabled ? "Beta" : isRemoteAccessPaused(remote) ? "Paused" : remote.connected ? "Connected" : "Not connected"}
                tone={!remote?.enabled ? "info" : isRemoteAccessPaused(remote) ? "warn" : remote.connected ? "ok" : "bad"}
                action={{ label: remote?.enabled ? "Manage" : "Turn on", onClick: () => setRemoteOpen(true) }}
              />
            )}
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
                    : "Needs your own domain on Cloudflare"
              }
              chip={tunnelReady ? "Running" : tunnel.enabled ? "Stopped" : "Not set up"}
              tone={tunnelReady ? "ok" : tunnel.enabled ? "warn" : "off"}
              action={{ label: tunnel.enabled ? "Manage" : "Set up", onClick: () => setService("tunnel") }}
            />
            {isDemoMode ? null : (
              <GalleryItem
                icon="firewall"
                title="VPN"
                sub={
                  vpn?.enabled
                    ? `${vpn.peers.length} ${vpn.peers.length === 1 ? "device" : "devices"} · ${vpn.peers.filter((p) => p.connected && !p.disabled).length} connected`
                    : "Your devices join home with WireGuard"
                }
                chip={!vpn?.enabled ? "Off" : vpn.running ? "On" : "Cannot start"}
                tone={!vpn?.enabled ? "off" : vpn.running ? "ok" : "bad"}
                action={{ label: vpn?.enabled ? "Manage" : "Turn on", onClick: () => setVpnOpen(true) }}
              />
            )}
          </Gallery>
        </Card>
      </CardGrid>
      {addressDialog && address.data ? <FixedAddressDialog saved={address.data} fixed={addressDialog === "fixed"} onOpenChange={(open) => !open && setAddressDialog(null)} /> : null}
      {service === "tailscale" ? <TailscaleDialog onOpenChange={() => setService(null)} /> : null}
      {service === "tunnel" ? <TunnelDialog onOpenChange={() => setService(null)} onOpenRemoteAccess={() => (setService(null), setRemoteOpen(true))} /> : null}
      {vpnOpen ? <VpnDialog lanIp={main?.ip4 ?? null} onOpenChange={setVpnOpen} /> : null}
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
