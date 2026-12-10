import "server-only";

import { existsSync } from "node:fs";
import { readFile, rm, statfs, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { serverEnv } from "@/lib/server/env";
import { logServerAction } from "@/lib/server/logging/logger";
import { run } from "@/lib/server/platform/process";
import type { Machine, MachineAction, MachineChanges, MachinesHost, MachineState } from "@/lib/shared/contracts/machines";
import { interfaceXml, parseDomainXml, parseDomIfAddr, parseDomStats, usbXml, type DomainInfo } from "./domain-xml";
import { listUsb } from "./usb";

export const MACHINES_DIR = path.join(serverEnv.STORE_APP_DATA_ROOT, "machines");

const virsh = (args: string[], timeoutMs = 30_000) => run("virsh", ["-c", "qemu:///system", ...args], { timeoutMs, maxBuffer: 8 * 1024 * 1024 }).then((r) => r.stdout);

export const hostArch = (): "x86_64" | "aarch64" => (os.arch() === "arm64" ? "aarch64" : "x86_64");

/** The interface the default route leaves by, and whether it is Wi-Fi (macvtap cannot bridge Wi-Fi). */
export async function lanDevice(): Promise<{ device: string | null; blocked: string | null }> {
  const routes = await readFile("/proc/net/route", "utf8").catch(() => "");
  const device = routes.split("\n").map((l) => l.split(/\s+/)).find((c) => c[1] === "00000000")?.[0] ?? null;
  if (!device) return { device: null, blocked: "This server has no network cable connected." };
  if (existsSync(`/sys/class/net/${device}/wireless`)) return { device, blocked: "This server is on Wi-Fi: its own address needs a network cable." };
  return { device, blocked: null };
}

async function domains(): Promise<string[]> {
  const out = await virsh(["list", "--all", "--name"]);
  return out.split("\n").map((s) => s.trim()).filter(Boolean);
}

const infoCache = new Map<string, DomainInfo>();
async function info(id: string, fresh = false): Promise<DomainInfo> {
  const cached = infoCache.get(id);
  if (cached && !fresh) return cached;
  // The saved config: CPU, memory and network changes show at once, though they apply at the next start.
  const parsed = parseDomainXml(await virsh(["dumpxml", id, "--inactive"]), id);
  infoCache.set(id, parsed);
  return parsed;
}

async function diskGb(file: string | null) {
  if (!file) return 0;
  const out = await run("qemu-img", ["info", "--output=json", "-U", file], { timeoutMs: 15_000 }).then((r) => r.stdout, () => "{}");
  return Math.round((JSON.parse(out)["virtual-size"] ?? 0) / 1024 ** 3);
}

// Previous CPU sample per domain, for a percentage between two lists.
const cpuSamples = new Map<string, { ns: number; at: number }>();
const addresses = new Map<string, { ip: string | null; at: number }>();

/** Machines being created, shown in the list before libvirt knows them. */
export const pending = new Map<string, Machine>();

const STATE: Record<string, MachineState> = { "1": "running", "3": "paused", "5": "off", "6": "failed", "7": "paused" };

export async function machinesHost(): Promise<MachinesHost> {
  const base = { arch: hostArch(), cpus: os.cpus().length, memoryMb: Math.round(os.totalmem() / 1024 ** 2) };
  const fs = await statfs(existsSync(MACHINES_DIR) ? MACHINES_DIR : serverEnv.STORE_APP_DATA_ROOT).catch(() => null);
  const diskFreeGb = fs ? Math.round((fs.bavail * fs.bsize) / 1024 ** 3) : 0;
  const empty = { givenMemoryMb: 0, machinesDiskGb: 0, diskFreeGb, lanBlocked: null };
  if (existsSync("/.dockerenv")) return { ...base, ...empty, available: false, reason: "docker" };
  if (!existsSync("/dev/kvm")) return { ...base, ...empty, available: false, reason: "nokvm" };
  const list = await listMachines().catch(() => null);
  if (!list) return { ...base, ...empty, available: false, reason: "tools" };
  const lan = await lanDevice();
  return {
    ...base,
    available: true,
    reason: null,
    givenMemoryMb: list.reduce((n, m) => n + m.memoryMb, 0),
    machinesDiskGb: list.reduce((n, m) => n + m.diskGb, 0),
    diskFreeGb,
    lanBlocked: lan.blocked,
  };
}

export async function listMachines(): Promise<Machine[]> {
  const ids = await domains();
  const stats = parseDomStats(ids.length ? await virsh(["domstats", "--state", "--cpu-total", "--balloon", "--vcpu"]) : "");
  const autostarted = new Set((await virsh(["list", "--all", "--autostart", "--name"])).split("\n").map((s) => s.trim()));
  const usbNames = new Map((await listUsb()).map((u) => [u.id, u]));
  const now = Date.now();
  const out: Machine[] = [];
  for (const id of ids) {
    const s = stats.get(id) ?? {};
    const d = await info(id);
    const state = STATE[s["state.state"] ?? "5"] ?? "off";
    const ns = Number(s["cpu.time"] ?? 0);
    const prev = cpuSamples.get(id);
    cpuSamples.set(id, { ns, at: now });
    const cpuPct = prev && state === "running" && now > prev.at ? Math.min(100, Math.max(0, ((ns - prev.ns) / 1e6 / (now - prev.at) / Math.max(1, d.cpus)) * 100)) : 0;
    const rss = Number(s["balloon.rss"] ?? 0);
    const memPct = state === "running" && d.memoryMb ? Math.min(100, (rss / 1024 / d.memoryMb) * 100) : 0;
    let address: string | null = null;
    if (state === "running") {
      const known = addresses.get(id);
      if (known && now - known.at < 60_000) address = known.ip;
      else {
        address = parseDomIfAddr(await virsh(["domifaddr", id, "--source", "agent"], 8_000).catch(() => "")) ?? parseDomIfAddr(await virsh(["domifaddr", id, "--source", "lease"], 8_000).catch(() => ""));
        addresses.set(id, { ip: address, at: now });
      }
    }
    out.push({
      id,
      name: d.name,
      os: d.os,
      state,
      cpus: d.cpus,
      memoryMb: d.memoryMb,
      diskGb: await diskGb(d.disk),
      autostart: autostarted.has(id),
      network: d.network,
      mac: d.mac,
      address,
      usb: d.usb.map((u) => ({ ...(usbNames.get(u) ?? { id: u, name: u, meta: "USB device", busy: null }), plugged: usbNames.has(u) })),
      cpuPct: Math.round(cpuPct),
      memPct: Math.round(memPct),
      uptimeSec: null,
      progress: null,
      // A failed start at creation leaves the machine defined but off: keep saying why.
      error: pending.get(id)?.error ?? null,
    });
  }
  return [...out, ...[...pending.values()].filter((p) => !ids.includes(p.id))];
}

export async function machineAction(id: string, action: MachineAction) {
  if (action === "restart") {
    // A guest reboot keeps the same QEMU, so saved CPU, memory and network would never apply:
    // switch off, then start once libvirt says it is off. Runs on after the request returns.
    await virsh(["shutdown", id], 60_000);
    addresses.delete(id);
    void (async () => {
      for (let i = 0; i < 90; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        if ((await virsh(["domstate", id])).trim() !== "shut off") continue;
        await virsh(["start", id], 60_000);
        addresses.delete(id);
        return;
      }
      throw new Error("It did not switch off within three minutes.");
    })().catch((error: unknown) =>
      logServerAction({ level: "error", layer: "system", action: "machines.restart", status: "error", message: error instanceof Error ? error.message : String(error), meta: { id } }),
    );
    return;
  }
  const verb = { start: "start", shutdown: "shutdown", "force-off": "destroy" }[action];
  await virsh([verb, id], 60_000);
  addresses.delete(id);
  if (action === "start") pending.delete(id);
}

/** Changes from the settings dialog. CPU and memory apply at the next restart; USB and the disk at once. */
export async function changeMachine(id: string, changes: MachineChanges) {
  const d = await info(id, true);
  const running = (await virsh(["domstate", id])).trim() === "running";
  if (changes.cpus && changes.cpus !== d.cpus) {
    await virsh(["setvcpus", id, String(changes.cpus), "--config", "--maximum"]);
    await virsh(["setvcpus", id, String(changes.cpus), "--config"]);
  }
  if (changes.memoryMb && changes.memoryMb !== d.memoryMb) {
    const kib = String(changes.memoryMb * 1024);
    await virsh(["setmaxmem", id, kib, "--config"]);
    await virsh(["setmem", id, kib, "--config"]);
  }
  if (changes.diskGb && d.disk) {
    const now = await diskGb(d.disk);
    if (changes.diskGb > now) {
      if (running) await virsh(["blockresize", id, d.disk, `${changes.diskGb}G`]);
      else await run("qemu-img", ["resize", d.disk, `${changes.diskGb}G`], { timeoutMs: 60_000 });
    }
  }
  if (typeof changes.autostart === "boolean") await virsh(changes.autostart ? ["autostart", id] : ["autostart", id, "--disable"]);
  if (changes.network && changes.network !== d.network) {
    const lan = await lanDevice();
    if (changes.network === "lan" && lan.blocked) throw new Error(lan.blocked);
    const xml = await virsh(["dumpxml", id, "--inactive"]);
    const next = xml.replace(/<interface type='(?:direct|network|bridge)'[\s\S]*?<\/interface>/, interfaceXml(changes.network, lan.device, d.os === "windows", d.mac));
    await defineXml(next);
  }
  if (changes.usb) {
    const plugged = new Set((await listUsb()).map((u) => u.id));
    for (const u of changes.usb.filter((u) => !d.usb.includes(u))) await attachUsb(id, u, running && plugged.has(u), "attach-device");
    for (const u of d.usb.filter((u) => !changes.usb!.includes(u))) await attachUsb(id, u, running && plugged.has(u), "detach-device");
  }
  infoCache.delete(id);
}

async function attachUsb(id: string, usb: string, live: boolean, verb: "attach-device" | "detach-device") {
  const file = path.join(os.tmpdir(), `homeio-usb-${process.pid}-${usb.replace(":", "-")}.xml`);
  await writeFile(file, usbXml(usb));
  try {
    await virsh([verb, id, file, "--config", ...(live ? ["--live"] : [])]);
  } finally {
    await rm(file, { force: true });
  }
}

export async function defineXml(xml: string) {
  const file = path.join(os.tmpdir(), `homeio-domain-${process.pid}-${Date.now()}.xml`);
  await writeFile(file, xml);
  try {
    await virsh(["define", file]);
  } finally {
    await rm(file, { force: true });
  }
}

/** Switch it off, forget it, and delete its disk (Homeio's machines keep theirs under AppData/machines). */
export async function deleteMachine(id: string) {
  const d = await info(id, true);
  await virsh(["destroy", id]).catch(() => undefined);
  await virsh(["undefine", id, "--nvram", "--tpm"]).catch(() => virsh(["undefine", id, "--nvram"]));
  infoCache.delete(id);
  const dir = d.disk ? path.dirname(d.disk) : null;
  if (dir && dir.startsWith(`${MACHINES_DIR}/`)) await rm(dir, { recursive: true, force: true });
}

/** The VNC port of a running machine, for the console relay. */
export async function vncPort(id: string) {
  // Only the running machine's XML has the port libvirt picked.
  return parseDomainXml(await virsh(["dumpxml", id]), id).vncPort;
}

export async function knownIds() {
  return [...(await domains()), ...pending.keys()];
}

/** A small WebP of a running machine's screen, for its card. QEMU writes PPM (P6) or PNG. */
export async function screenThumb(id: string): Promise<Buffer | null> {
  const sharp = (await import("sharp")).default;
  const file = path.join(os.tmpdir(), `homeio-screen-${process.pid}-${id}`);
  try {
    await virsh(["screenshot", id, file], 10_000);
    const data = await readFile(file);
    const ppm = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(data.subarray(0, 32).toString("latin1"));
    const image = ppm
      ? sharp(data.subarray(ppm[0].length), { raw: { width: Number(ppm[1]), height: Number(ppm[2]), channels: 3 } })
      : sharp(data);
    return await image.resize({ width: 480 }).webp({ quality: 70 }).toBuffer();
  } catch {
    return null;
  } finally {
    await rm(file, { force: true });
  }
}
