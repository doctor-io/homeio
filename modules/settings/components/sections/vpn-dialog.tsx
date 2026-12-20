"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toString as qrToSvg } from "qrcode";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Switch } from "@/components/ui/switch";
import { formatBytesCompact } from "@/lib/client/format";
import { cn } from "@/lib/utils";
import type { VpnPeer, VpnSettings, VpnStatus, VpnTunnel } from "@/lib/shared/contracts/vpn";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { DANGER_BUTTON, ITEM, LIST, TAG } from "@/modules/settings/components/sections/remote-access-dialog";
import { Notice, PRIMARY_BUTTON, SECONDARY_BUTTON, errorText } from "@/modules/settings/components/settings-parts";

export const VPN_KEY = ["network", "vpn"] as const;
const URL = "/api/v1/vpn";
const SMALL = "h-8 shrink-0 rounded-full bg-surface-2 px-3.5 text-[13px] font-extrabold whitespace-nowrap hover:bg-surface-3 disabled:opacity-50";
const INPUT = "h-12 w-full min-w-0 rounded-[14px] border border-line bg-surface px-4 text-[15px] font-semibold outline-none focus:border-2 focus:border-accent-fill";
const HINT = "text-[13px] font-semibold text-fg-2";

/** Refreshes every 10 s while open, so handshakes and traffic move. */
export function useVpn(watch = false) {
  return useQuery({ queryKey: VPN_KEY, queryFn: () => apiJson<VpnStatus>(URL), refetchInterval: watch ? 10_000 : false });
}

const TUNNEL_TEXT: Record<VpnTunnel, string> = { split: "Home network only", full: "All traffic" };

function ago(iso: string) {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const date = new Date(iso);
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (minutes < 24 * 60 && date.getDate() === new Date().getDate()) return `today at ${time}`;
  if (minutes < 48 * 60) return `yesterday at ${time}`;
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
}

function peerState(peer: VpnPeer) {
  if (peer.disabled) return { tag: "Off", tone: "off" as const, hint: peer.lastHandshake ? `Last seen ${ago(peer.lastHandshake)}` : "Never connected" };
  if (peer.connected) return { tag: "Connected", tone: "ok" as const, hint: `↓ ${formatBytesCompact(peer.txBytes, 1)} ↑ ${formatBytesCompact(peer.rxBytes, 1)}` };
  return { tag: null, tone: "off" as const, hint: peer.lastHandshake ? `Last seen ${ago(peer.lastHandshake)}` : "Never connected" };
}

function DeviceIcon({ size = 40 }: { size?: number }) {
  return (
    <span className="flex shrink-0 items-center justify-center rounded-[13px] bg-surface-2 text-fg" style={{ width: size, height: size, borderRadius: size > 40 ? 18 : 13 }}>
      <svg width={size / 2} height={size / 2} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="7" y="2" width="10" height="20" rx="2.5" />
        <path d="M11 18h2" />
      </svg>
    </span>
  );
}

function Head({ icon = "firewall", title, tag, children }: { icon?: "firewall" | "phone"; title: string; tag?: React.ReactNode; children: React.ReactNode }) {
  return (
    <DialogHeader className="flex-row items-center gap-3.5 pr-10">
      <HomeioIcon name={icon} size={56} />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2.5"><DialogTitle>{title}</DialogTitle>{tag}</span>
        <DialogDescription>{children}</DialogDescription>
      </span>
    </DialogHeader>
  );
}

const Dot = ({ color }: { color: string }) => <span className="size-2 shrink-0 rounded-full" style={{ background: color }} />;

function TunnelChoice({ value, onChange }: { value: VpnTunnel; onChange: (value: VpnTunnel) => void }) {
  const options: [VpnTunnel, string, string][] = [
    ["split", "Home network only", "Your apps and devices at home. The rest stays on the phone's own connection"],
    ["full", "All traffic", "Everything goes through home, as on a public Wi-Fi you don't trust"],
  ];
  return (
    <div role="radiogroup" aria-label="What goes through the VPN" className="flex flex-col gap-2">
      <span className="text-[14px] font-extrabold">What goes through the VPN</span>
      <div className="flex flex-col gap-3 sm:flex-row">
        {options.map(([key, title, hint]) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={value === key}
            onClick={() => onChange(key)}
            className={cn(
              "flex min-w-0 flex-1 items-start gap-3 rounded-[18px] text-left",
              value === key ? "border-2 border-accent-fill px-[15px] py-[13px]" : "border border-line px-4 py-3.5",
            )}
          >
            <span className={cn("mt-0.5 size-5 shrink-0 rounded-full", value === key ? "border-[6px] border-accent-fill" : "border-2 border-fg-2")} />
            <span className="flex min-w-0 grow flex-col gap-0.5">
              <span className="text-[15px] font-extrabold">{title}</span>
              <span className={HINT}>{hint}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** The device's .conf, drawn as a QR code here: the key never goes to another service. */
function useDeviceConfig(id: string, version: string) {
  return useQuery({
    queryKey: [...VPN_KEY, "config", id, version],
    queryFn: async () => {
      const response = await fetch(`${URL}/peers/${id}/config`, { cache: "no-store" });
      const text = await response.text();
      if (!response.ok) throw new Error((JSON.parse(text || "{}") as { error?: string }).error ?? "The file could not be made.");
      return { svg: await qrToSvg(text, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#111318", light: "#FFFFFF" } }) };
    },
    staleTime: Infinity,
    gcTime: 0,
  });
}

type View = { name: "main" } | { name: "add" } | { name: "device"; id: string } | { name: "settings" };

/** Boards CVpn_setup / on / add / device / settings / error. */
export function VpnDialog({ lanIp, onOpenChange }: { lanIp: string | null; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const status = useVpn(true);
  const data = status.data;
  const [view, setView] = useState<View>({ name: "main" });
  const save = (next: VpnStatus) => queryClient.setQueryData(VPN_KEY, next);
  const refresh = () => queryClient.invalidateQueries({ queryKey: VPN_KEY });
  const close = () => onOpenChange(false);

  const enable = useMutation({ mutationFn: () => apiJson<VpnStatus>(URL, { method: "POST" }), onSuccess: save });
  const disable = useMutation({ mutationFn: () => apiJson<VpnStatus>(URL, { method: "DELETE" }), onSuccess: (next) => (save(next), enable.reset()) });

  const port = data?.settings.port ?? 51820;
  const server = lanIp?.split("/")[0] ?? "this server";
  const failure = enable.error ? errorText(enable.error) : data?.enabled && !data.running ? data.error : null;
  const main = !data ? null : failure ? "error" : data.enabled ? "on" : "setup";

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className={cn("max-h-[88vh] overflow-y-auto", view.name === "device" ? "sm:max-w-[760px]" : "sm:max-w-[680px]")}>
        {status.error ? <Notice tone="bad">{errorText(status.error)}</Notice> : null}

        {view.name === "main" && main === "setup" ? (
          <>
            <Head title="VPN">Your phone and laptop join the home network from anywhere, with WireGuard.</Head>
            <ul className={LIST}>
              {(
                [
                  ["phone", "Add a device with a QR code", "Scan it in the WireGuard app on iPhone or Android, or download the file", false],
                  ["language", "Open apps by name", (data!.apps.slice(0, 2).map((a) => a.host).join(" · ") || `jellyfin.${data!.settings.suffix}`), true],
                  ["secret-key", "Keys stay on this server", "No account, no relay. Traffic goes straight to your home", false],
                ] as const
              ).map(([icon, title, hint, mono]) => (
                <li key={title} className={ITEM}>
                  <HomeioIcon name={icon} size={32} />
                  <span className="flex min-w-0 grow flex-col">
                    <span className="text-[15px] font-extrabold">{title}</span>
                    <span className={cn(HINT, mono && "truncate font-mono font-medium")}>{hint}</span>
                  </span>
                </li>
              ))}
            </ul>
            <RouterNote port={port} server={server} />
            <div className="flex flex-wrap items-center gap-2.5">
              <button type="button" className={SECONDARY_BUTTON} onClick={() => setView({ name: "settings" })}>Settings</button>
              <span className="grow" />
              <button type="button" className={SECONDARY_BUTTON} onClick={close}>Cancel</button>
              <button type="button" className={PRIMARY_BUTTON} disabled={enable.isPending} onClick={() => enable.mutate()}>
                {enable.isPending ? "Turning on…" : "Turn on"}
              </button>
            </div>
          </>
        ) : null}

        {view.name === "main" && main === "on" && data ? (
          <OnView data={data} server={server} onAdd={() => setView({ name: "add" })} onOpen={(id) => setView({ name: "device", id })} onSettings={() => setView({ name: "settings" })} onClose={close} disable={disable} />
        ) : null}

        {view.name === "main" && main === "error" ? (
          <>
            <Head
              title="VPN"
              tag={<span className={cn(TAG, "bg-danger-soft text-danger-ink")}><Dot color="#E5484D" />Cannot start</span>}
            >
              Your devices and settings are kept. Nothing else on the server changed.
            </Head>
            <div className="flex gap-3 rounded-[18px] bg-danger-soft px-4 py-3.5 text-[13px] leading-[1.45] font-semibold text-danger-ink">
              <span className="text-[18px] font-black">!</span>
              <span className="flex flex-col gap-0.5">
                <span className="text-[15px] font-extrabold">{failure?.split(". ")[0]}</span>
                {failure?.includes(". ") ? <span>{failure.slice(failure.indexOf(". ") + 2)}</span> : null}
              </span>
            </div>
            <ul className={LIST}>
              <li className={ITEM}>
                <HomeioIcon name="containers" size={32} />
                <span className="flex min-w-0 grow flex-col">
                  <span className="text-[15px] font-extrabold">Its log is in Monitor › Docker</span>
                  <span className={cn(HINT, "font-mono font-medium")}>homeio-vpn</span>
                </span>
              </li>
            </ul>
            {disable.error ? <Notice tone="bad">{errorText(disable.error)}</Notice> : null}
            <div className="flex items-center gap-2.5">
              <button type="button" className={DANGER_BUTTON} disabled={disable.isPending} onClick={() => disable.mutate()}>Turn off</button>
              <span className="grow" />
              <button type="button" className={SECONDARY_BUTTON} onClick={close}>Close</button>
              <button type="button" className={PRIMARY_BUTTON} disabled={enable.isPending} onClick={() => enable.mutate()}>
                {enable.isPending ? "Trying…" : "Try again"}
              </button>
            </div>
          </>
        ) : null}

        {view.name === "add" ? <AddView onBack={() => setView({ name: "main" })} onAdded={(peer) => (void refresh(), setView({ name: "device", id: peer.id }))} /> : null}

        {view.name === "device" && data ? (
          <DeviceView peer={data.peers.find((p) => p.id === view.id) ?? null} suffix={data.settings.suffix} firstApp={data.apps[0]?.host ?? null} onDone={() => setView({ name: "main" })} />
        ) : null}

        {view.name === "settings" && data ? <SettingsView data={data} server={server} onBack={() => setView({ name: "main" })} onSaved={save} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function RouterNote({ port, server }: { port: number; server: string }) {
  return (
    <div className="flex gap-3 rounded-[18px] bg-warn-soft px-4 py-3.5 text-[13px] leading-[1.45] font-semibold text-warn-ink">
      <span className="text-[18px] font-black">!</span>
      <span className="flex flex-col gap-0.5">
        <span className="text-[15px] font-extrabold">One step on your router</span>
        <span>Forward UDP port {port} to this server, {server}. Without it, devices cannot reach the VPN from outside.</span>
      </span>
    </div>
  );
}

function OnView({
  data,
  server,
  onAdd,
  onOpen,
  onSettings,
  onClose,
  disable,
}: {
  data: VpnStatus;
  server: string;
  onAdd: () => void;
  onOpen: (id: string) => void;
  onSettings: () => void;
  onClose: () => void;
  disable: { isPending: boolean; error: unknown; mutate: () => void };
}) {
  const connected = data.peers.filter((p) => p.connected && !p.disabled).length;
  return (
    <>
      <Head
        title="VPN"
        tag={<span className={cn(TAG, "bg-ok-soft text-ok-ink")}><Dot color="#22C55E" />On · {connected} {connected === 1 ? "device" : "devices"} connected</span>}
      >
        {data.endpoint ? (
          <>Devices dial <span className="font-mono text-fg">{data.endpoint}:{data.settings.port}</span>. UDP {data.settings.port} must reach {server}.</>
        ) : (
          <>The public address was not found. Type it in Settings so devices know where to dial.</>
        )}
      </Head>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <span className="grow text-[14px] font-extrabold">Devices</span>
          <button type="button" className={cn(SMALL, "bg-accent-fill text-white hover:bg-accent-fill hover:brightness-110")} onClick={onAdd}>Add a device</button>
        </div>
        {data.peers.length ? (
          <ul className={LIST}>
            {data.peers.map((peer) => {
              const state = peerState(peer);
              return (
                <li key={peer.id} className={ITEM}>
                  <DeviceIcon />
                  <span className="flex min-w-0 grow flex-col">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-[15px] font-extrabold">{peer.name}</span>
                      {state.tag ? (
                        <span className={cn(TAG, "h-6", state.tone === "ok" ? "bg-ok-soft text-ok-ink" : "bg-surface-2 text-fg-2")}>
                          {state.tone === "ok" ? <Dot color="#22C55E" /> : null}
                          {state.tag}
                        </span>
                      ) : null}
                    </span>
                    <span className={cn(HINT, "truncate")}>{peer.address} · {TUNNEL_TEXT[peer.tunnel]} · {state.hint}</span>
                  </span>
                  <button type="button" className={SMALL} onClick={() => onOpen(peer.id)} aria-label={`Open ${peer.name}`}>Open</button>
                </li>
              );
            })}
          </ul>
        ) : (
          <span className={HINT}>No device yet. Add your phone to start.</span>
        )}
      </div>
      {data.apps.length ? (
        <div className="flex flex-col gap-2">
          <span className="text-[14px] font-extrabold">Apps by name</span>
          <div className="flex flex-wrap gap-2">
            {data.apps.map((app) => (
              <span key={app.appId} className="inline-flex h-8 items-center rounded-[10px] bg-surface-2 px-3 font-mono text-[13px] font-medium whitespace-nowrap">{app.host}</span>
            ))}
          </div>
          <span className={HINT}>From a connected device, type the name in the browser. No port to remember.</span>
        </div>
      ) : null}
      {disable.error ? <Notice tone="bad">{errorText(disable.error)}</Notice> : null}
      <div className="flex items-center gap-2.5">
        <button type="button" className={DANGER_BUTTON} disabled={disable.isPending} onClick={() => disable.mutate()}>Turn off</button>
        <button type="button" className={SECONDARY_BUTTON} onClick={onSettings}>Settings</button>
        <span className="grow" />
        <button type="button" className={SECONDARY_BUTTON} onClick={onClose}>Done</button>
      </div>
    </>
  );
}

function AddView({ onBack, onAdded }: { onBack: () => void; onAdded: (peer: VpnPeer) => void }) {
  const [name, setName] = useState("");
  const [tunnel, setTunnel] = useState<VpnTunnel>("split");
  const add = useMutation({ mutationFn: () => apiJson<VpnPeer>(`${URL}/peers`, { method: "POST", body: { name: name.trim(), tunnel } }), onSuccess: onAdded });
  return (
    <form className="contents" onSubmit={(event) => (event.preventDefault(), name.trim() && add.mutate())}>
      <Head icon="phone" title="Add a device">Each phone or computer gets its own key. You can turn one off without touching the others.</Head>
      <label className="flex flex-col gap-2 text-[14px] font-extrabold">
        Name
        <input autoFocus maxLength={40} placeholder="Pixel 8" className={INPUT} value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <TunnelChoice value={tunnel} onChange={setTunnel} />
      {add.error ? <Notice tone="bad">{errorText(add.error)}</Notice> : null}
      <div className="flex items-center gap-2.5">
        <span className="grow" />
        <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>Cancel</button>
        <button type="submit" className={PRIMARY_BUTTON} disabled={!name.trim() || add.isPending}>{add.isPending ? "Adding…" : "Add"}</button>
      </div>
    </form>
  );
}

function DeviceView({ peer, suffix, firstApp, onDone }: { peer: VpnPeer | null; suffix: string; firstApp: string | null; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(peer?.name ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The file changes with the tunnel; the name only sits in a comment.
  const config = useDeviceConfig(peer?.id ?? "", `${peer?.tunnel}`);
  const refresh = () => queryClient.invalidateQueries({ queryKey: VPN_KEY });
  const patch = useMutation({
    mutationFn: (body: { name?: string; disabled?: boolean; tunnel?: VpnTunnel }) => apiJson<VpnPeer>(`${URL}/peers/${peer!.id}`, { method: "PATCH", body }),
    onSuccess: () => (setRenaming(false), void refresh()),
  });
  const remove = useMutation({ mutationFn: () => apiJson(`${URL}/peers/${peer!.id}`, { method: "DELETE" }), onSuccess: () => (void refresh(), onDone()) });
  useEffect(() => setName(peer?.name ?? ""), [peer?.name]);

  if (!peer) return <Notice tone="bad">This device was deleted.</Notice>;
  const file = `${peer.name.replace(/[^\w.-]+/g, "-").slice(0, 15) || "homeio"}.conf`;
  const tag = peer.disabled
    ? { text: "Off", ok: false }
    : peer.connected
      ? { text: "Connected", ok: true }
      : { text: peer.lastHandshake ? `Last seen ${ago(peer.lastHandshake)}` : "Waiting for its first connection", ok: false };

  return (
    <>
      <DialogHeader className="flex-row items-center gap-3.5 pr-10">
        <DeviceIcon size={56} />
        <span className="flex min-w-0 grow flex-col gap-1">
          {renaming ? (
            <form className="flex items-center gap-2" onSubmit={(event) => (event.preventDefault(), name.trim() && patch.mutate({ name: name.trim() }))}>
              <DialogTitle className="sr-only">{peer.name}</DialogTitle>
              <input autoFocus aria-label="Device name" maxLength={40} className={cn(INPUT, "h-11")} value={name} onChange={(event) => setName(event.target.value)} />
              <button type="submit" className={PRIMARY_BUTTON} disabled={!name.trim() || patch.isPending}>Save</button>
            </form>
          ) : (
            <span className="flex flex-wrap items-center gap-2.5">
              <DialogTitle>{peer.name}</DialogTitle>
              <span className={cn(TAG, tag.ok ? "bg-ok-soft text-ok-ink" : "bg-surface-2 text-fg-2")}>{tag.ok ? <Dot color="#22C55E" /> : null}{tag.text}</span>
            </span>
          )}
          <DialogDescription>Scan this code with the {peer.tunnel === "full" ? "device" : "phone"} to add it.</DialogDescription>
        </span>
      </DialogHeader>
      <div className="flex flex-col items-start gap-6 sm:flex-row">
        <div className="flex shrink-0 flex-col items-center gap-2.5">
          <div className="box-border flex size-[248px] items-center justify-center rounded-[20px] border border-line bg-white p-4">
            {config.data ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(config.data.svg)}`} alt={`QR code with the ${peer.name} configuration`} width={216} height={216} />
            ) : config.error ? (
              <span className="text-center text-[13px] font-semibold text-danger-ink">{errorText(config.error)}</span>
            ) : (
              <span role="img" aria-label="Making the code" className="size-5 animate-spin rounded-full border-[3px] border-line border-t-accent-fill" />
            )}
          </div>
          {config.data ? (
            <a
              className={cn(SMALL, "inline-flex items-center gap-2")}
              download={file}
              href={`${URL}/peers/${peer.id}/config`}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>
              Download {file}
            </a>
          ) : null}
        </div>
        <div className="flex min-w-0 grow flex-col gap-3.5">
          <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
            {[
              "Install WireGuard from the App Store or Google Play",
              "Tap +, then Scan from QR code",
              <>Turn it on and open <span className="font-mono text-[13px]">{firstApp ?? `jellyfin.${suffix}`}</span></>,
            ].map((text, i) => (
              <li key={i} className="flex items-start gap-2.5 text-[14px] font-semibold">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[13px] font-extrabold text-accent-ink">{i + 1}</span>
                <span>{text}</span>
              </li>
            ))}
          </ol>
          <div className="flex gap-3 rounded-[18px] bg-warn-soft px-3.5 py-3 text-[13px] leading-[1.45] font-semibold text-warn-ink">
            <span className="text-[16px] font-black">!</span>
            <span>The code holds this device&apos;s key. Show it only to the {peer.name}.</span>
          </div>
          <ul className={LIST}>
            <li className={cn(ITEM, "min-h-[52px]")}>
              <span className="flex min-w-0 grow flex-col">
                <span className="text-[14px] font-extrabold">{TUNNEL_TEXT[peer.tunnel]}</span>
                <span className={HINT}>{peer.address} · change it, then scan again</span>
              </span>
              <button type="button" className={SMALL} disabled={patch.isPending} onClick={() => patch.mutate({ tunnel: peer.tunnel === "full" ? "split" : "full" })}>
                Change
              </button>
            </li>
            <li className={cn(ITEM, "min-h-[52px]")}>
              <span className="grow text-[14px] font-extrabold">Allowed to connect</span>
              <Switch aria-label={`Allow ${peer.name} to connect`} checked={!peer.disabled} disabled={patch.isPending} onCheckedChange={(on) => patch.mutate({ disabled: !on })} />
            </li>
          </ul>
        </div>
      </div>
      {patch.error || remove.error ? <Notice tone="bad">{errorText(patch.error ?? remove.error)}</Notice> : null}
      <div className="flex flex-wrap items-center gap-2.5">
        <button type="button" className={DANGER_BUTTON} disabled={remove.isPending} onClick={() => (confirmDelete ? remove.mutate() : setConfirmDelete(true))}>
          {confirmDelete ? `Delete ${peer.name} for good` : "Delete"}
        </button>
        {renaming ? null : <button type="button" className={SECONDARY_BUTTON} onClick={() => setRenaming(true)}>Rename</button>}
        <span className="grow" />
        <button type="button" className={PRIMARY_BUTTON} onClick={onDone}>Done</button>
      </div>
    </>
  );
}

function SettingsView({ data, server, onBack, onSaved }: { data: VpnStatus; server: string; onBack: () => void; onSaved: (next: VpnStatus) => void }) {
  const [form, setForm] = useState({
    endpoint: data.settings.endpoint,
    port: String(data.settings.port),
    subnet: data.settings.subnet,
    suffix: data.settings.suffix,
    upstream: data.settings.upstream.join(", "),
    peerToPeer: data.settings.peerToPeer,
  });
  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: event.target.value });
  const saveSettings = useMutation({
    mutationFn: () =>
      apiJson<VpnStatus>(`${URL}/settings`, {
        method: "PUT",
        body: {
          endpoint: form.endpoint.trim(),
          port: Number(form.port),
          subnet: form.subnet.trim(),
          suffix: form.suffix.trim(),
          upstream: form.upstream.split(/[\s,]+/).filter(Boolean),
          peerToPeer: form.peerToPeer,
        } satisfies VpnSettings,
      }),
    onSuccess: (next) => (onSaved(next), onBack()),
  });
  const detected = data.endpoint && !data.settings.endpoint ? `${data.endpoint} (found for you)` : "Your public IP, found for you";

  return (
    <form className="contents" onSubmit={(event) => (event.preventDefault(), saveSettings.mutate())}>
      <Head title="VPN settings">Changing the address, port or subnet means scanning each device again.</Head>
      <label className="flex flex-col gap-2 text-[14px] font-extrabold">
        Public address
        <input className={INPUT} placeholder={detected} value={form.endpoint} onChange={set("endpoint")} spellCheck={false} />
        <span className={HINT}>Leave it empty to use your public IP. Type a name like home.example.com if your IP changes.</span>
      </label>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-2 text-[14px] font-extrabold">Port (UDP)<input inputMode="numeric" className={cn(INPUT, "font-mono font-medium")} value={form.port} onChange={set("port")} /></label>
        <label className="flex flex-col gap-2 text-[14px] font-extrabold">Device addresses<input className={cn(INPUT, "font-mono font-medium")} value={form.subnet} onChange={set("subnet")} spellCheck={false} /></label>
        <label className="flex flex-col gap-2 text-[14px] font-extrabold">App names end in<input className={cn(INPUT, "font-mono font-medium")} value={form.suffix} onChange={set("suffix")} spellCheck={false} /></label>
        <label className="flex flex-col gap-2 text-[14px] font-extrabold">
          Other names go to
          <input className={INPUT} placeholder={data.dnsApp ? `${data.dnsApp} on this server` : "This server's DNS"} value={form.upstream} onChange={set("upstream")} spellCheck={false} />
        </label>
      </div>
      <ul className={LIST}>
        <li className={ITEM}>
          <span className="flex min-w-0 grow flex-col">
            <span className="text-[15px] font-extrabold">Devices can reach each other</span>
            <span className={HINT}>Off: each device sees only home, not the other devices</span>
          </span>
          <Switch aria-label="Devices can reach each other" checked={form.peerToPeer} onCheckedChange={(on) => setForm({ ...form, peerToPeer: on })} />
        </li>
      </ul>
      {saveSettings.error ? <Notice tone="bad">{errorText(saveSettings.error)}</Notice> : null}
      <div className="flex flex-wrap items-center gap-2.5">
        <span className={cn(HINT, "grow")}>Forward UDP {form.port || data.settings.port} on your router to {server}.</span>
        <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>Cancel</button>
        <button type="submit" className={PRIMARY_BUTTON} disabled={saveSettings.isPending}>{saveSettings.isPending ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}
