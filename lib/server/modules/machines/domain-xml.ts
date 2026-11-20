import type { MachineNetwork, MachineOs } from "@/lib/shared/contracts/machines";

/**
 * libvirt domain XML for a Homeio machine, and the few reads back out of it.
 * Pure: the virsh calls live in libvirt.ts.
 */

export type DomainSpec = {
  id: string;
  name: string;
  os: MachineOs;
  arch: "x86_64" | "aarch64";
  cpus: number;
  memoryMb: number;
  disk: string;
  iso: string | null;
  network: MachineNetwork;
  /** The server's wired interface, for "lan". */
  lanDevice: string | null;
  usb: string[];
  mac?: string | null;
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export function interfaceXml(network: MachineNetwork, lanDevice: string | null, windows: boolean, mac?: string | null) {
  const model = `<model type='${windows ? "e1000e" : "virtio"}'/>`;
  const macXml = mac ? `<mac address='${esc(mac)}'/>` : "";
  return network === "lan"
    ? `<interface type='direct'>${macXml}<source dev='${esc(lanDevice ?? "")}' mode='bridge'/>${model}</interface>`
    : `<interface type='network'>${macXml}<source network='default'/>${model}</interface>`;
}

/** A USB stick given by vendor:product; "optional" lets the machine start while it is unplugged. */
export function usbXml(id: string) {
  const [vendor, product] = id.split(":");
  return `<hostdev mode='subsystem' type='usb' managed='yes'><source startupPolicy='optional'><vendor id='0x${esc(vendor)}'/><product id='0x${esc(product)}'/></source></hostdev>`;
}

export function domainXml(spec: DomainSpec) {
  const windows = spec.os === "windows";
  const arm = spec.arch === "aarch64";
  const diskBus = windows ? "sata" : "virtio";
  const cdBus = arm ? "scsi" : "sata";
  const meta = esc(JSON.stringify({ os: spec.os }));
  return `<domain type='kvm'>
<name>${esc(spec.id)}</name>
<title>${esc(spec.name)}</title>
<description>${meta}</description>
<memory unit='MiB'>${spec.memoryMb}</memory>
<vcpu>${spec.cpus}</vcpu>
<os firmware='efi'>
<type arch='${spec.arch}' machine='${arm ? "virt" : "q35"}'>hvm</type>
<firmware><feature enabled='${windows ? "yes" : "no"}' name='secure-boot'/>${windows ? "<feature enabled='yes' name='enrolled-keys'/>" : ""}</firmware>
<boot dev='hd'/>${spec.iso ? "<boot dev='cdrom'/>" : ""}
</os>
<features><acpi/>${arm ? "" : "<apic/>"}${windows ? "<hyperv><relaxed state='on'/><vapic state='on'/><spinlocks state='on' retries='8191'/></hyperv>" : ""}${windows ? "<smm state='on'/>" : ""}</features>
<cpu mode='host-passthrough'/>
<clock offset='${windows ? "localtime" : "utc"}'/>
<on_poweroff>destroy</on_poweroff>
<on_reboot>restart</on_reboot>
<on_crash>restart</on_crash>
<devices>
<disk type='file' device='disk'><driver name='qemu' type='qcow2' discard='unmap'/><source file='${esc(spec.disk)}'/><target dev='${windows ? "sda" : "vda"}' bus='${diskBus}'/></disk>
${spec.iso ? `<disk type='file' device='cdrom'><driver name='qemu' type='raw'/><source file='${esc(spec.iso)}'/><target dev='sdb' bus='${cdBus}'/><readonly/></disk>` : ""}
${arm ? "<controller type='scsi' model='virtio-scsi'/>" : ""}
<controller type='usb' model='qemu-xhci'/>
${interfaceXml(spec.network, spec.lanDevice, windows, spec.mac)}
<graphics type='vnc' port='-1' autoport='yes' listen='127.0.0.1'/>
<video><model type='${windows && !arm ? "vga" : "virtio"}'/></video>
<input type='tablet' bus='usb'/>
<input type='keyboard' bus='usb'/>
<channel type='unix'><target type='virtio' name='org.qemu.guest_agent.0'/></channel>
<rng model='virtio'><backend model='random'>/dev/urandom</backend></rng>
${windows ? "<tpm model='tpm-crb'><backend type='emulator' version='2.0'/></tpm>" : ""}
${spec.usb.map(usbXml).join("\n")}
</devices>
</domain>`;
}

/** What Homeio reads back from `virsh dumpxml`. */
export type DomainInfo = {
  name: string;
  os: MachineOs;
  cpus: number;
  memoryMb: number;
  disk: string | null;
  network: MachineNetwork;
  mac: string | null;
  usb: string[];
  vncPort: number | null;
};

const OSES: MachineOs[] = ["ubuntu", "debian", "windows", "haos", "android", "other"];

const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export function parseDomainXml(xml: string, id: string): DomainInfo {
  const pick = (re: RegExp) => re.exec(xml)?.[1] ?? null;
  let os: MachineOs = "other";
  try {
    const parsed = JSON.parse(unesc(pick(/<description>([\s\S]*?)<\/description>/) ?? "{}")) as { os?: string };
    if (OSES.includes(parsed.os as MachineOs)) os = parsed.os as MachineOs;
  } catch {
    // A machine made outside Homeio: its description is someone's prose.
  }
  const memory = Number(pick(/<memory unit='KiB'>(\d+)<\/memory>/) ?? 0) / 1024 || Number(pick(/<memory unit='MiB'>(\d+)<\/memory>/) ?? 0);
  const iface = pick(/(<interface type='(?:direct|network|bridge)'[\s\S]*?<\/interface>)/) ?? "";
  const usb = [...xml.matchAll(/<hostdev mode='subsystem' type='usb'[\s\S]*?<vendor id='0x([0-9a-f]{4})'\/>\s*<product id='0x([0-9a-f]{4})'\/>/gi)].map((m) => `${m[1].toLowerCase()}:${m[2].toLowerCase()}`);
  const port = Number(pick(/<graphics type='vnc' port='(\d+)'/));
  return {
    name: unesc(pick(/<title>([\s\S]*?)<\/title>/) ?? id),
    os,
    cpus: Number(pick(/<vcpu[^>]*>(\d+)<\/vcpu>/) ?? 1),
    memoryMb: Math.round(memory),
    disk: (() => {
      const d = pick(/<disk type='file' device='disk'>[\s\S]*?<source file='([^']+)'/);
      return d ? unesc(d) : null;
    })(),
    network: iface.includes("type='direct'") ? "lan" : "nat",
    mac: /<mac address='([^']+)'/.exec(iface)?.[1] ?? null,
    usb,
    vncPort: port > 0 ? port : null,
  };
}

/** `virsh domstats` output: one block per domain of key=value lines. */
export function parseDomStats(text: string) {
  const out = new Map<string, Record<string, string>>();
  let current: Record<string, string> | null = null;
  for (const line of text.split("\n")) {
    const head = /^Domain: '(.+)'$/.exec(line.trim());
    if (head) {
      current = {};
      out.set(head[1], current);
      continue;
    }
    const kv = /^\s+([\w.]+)=(.*)$/.exec(line);
    if (kv && current) current[kv[1]] = kv[2];
  }
  return out;
}

/** The first IPv4 in `virsh domifaddr` output that is not loopback. */
export function parseDomIfAddr(text: string): string | null {
  for (const m of text.matchAll(/ipv4\s+(\d+\.\d+\.\d+\.\d+)\/\d+/g)) if (!m[1].startsWith("127.")) return m[1];
  return null;
}

/** Turn a display name into a domain name: "Home Assistant" → "homeio-home-assistant". */
export function domainId(name: string, taken: string[]) {
  const base = `homeio-${name.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "machine"}`;
  let id = base;
  for (let n = 2; taken.includes(id); n += 1) id = `${base}-${n}`;
  return id;
}
