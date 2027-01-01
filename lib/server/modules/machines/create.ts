import "server-only";

import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { logServerAction } from "@/lib/server/logging/logger";
import { resolvePathWithinFilesRoot } from "@/lib/server/modules/files/path-resolver";
import { run } from "@/lib/server/platform/process";
import type { Machine, MachineOs, NewMachine } from "@/lib/shared/contracts/machines";
import { domainId, domainXml } from "./domain-xml";
import { defineXml, hostArch, knownIds, lanDevice, MACHINES_DIR, pending } from "./libvirt";

const CACHE = path.join(MACHINES_DIR, ".downloads");

type Image = { url: string; file: string; sha256: string | null; kind: "iso" | "qcow2.xz" };

/** Find a file in a SHA256SUMS list by pattern, so point releases need no code change. */
async function fromSums(base: string, pattern: RegExp): Promise<Image> {
  const sums = await fetch(`${base}/SHA256SUMS`).then((r) => {
    if (!r.ok) throw new Error(`Could not read ${base}/SHA256SUMS (${r.status})`);
    return r.text();
  });
  const line = sums.split("\n").map((l) => l.trim().split(/\s+\*?/)).find((c) => c[1] && pattern.test(c[1]));
  if (!line) throw new Error("This system has no download for this server's processor.");
  return { url: `${base}/${line[1]}`, file: line[1], sha256: line[0], kind: "iso" };
}

/** Where each system downloads from, for this server's processor. Windows and Other use an ISO from Files. */
export async function imageFor(os: MachineOs, arch: "x86_64" | "aarch64"): Promise<Image | null> {
  const arm = arch === "aarch64";
  switch (os) {
    case "haos": {
      // A patch release can ship only Raspberry Pi images: take the newest stable one that has ours.
      const releases = (await fetch("https://api.github.com/repos/home-assistant/operating-system/releases?per_page=20", { headers: { Accept: "application/vnd.github+json" } }).then((r) => r.json())) as { prerelease?: boolean; draft?: boolean; assets?: { name: string; browser_download_url: string }[] }[];
      const want = arm ? /^haos_generic-aarch64-[\d.]+\.qcow2\.xz$/ : /^haos_ova-[\d.]+\.qcow2\.xz$/;
      const asset = (Array.isArray(releases) ? releases : []).filter((r) => !r.prerelease && !r.draft).flatMap((r) => r.assets ?? []).find((a) => want.test(a.name));
      if (!asset) throw new Error("Could not find the latest Home Assistant OS.");
      return { url: asset.browser_download_url, file: asset.name, sha256: null, kind: "qcow2.xz" };
    }
    case "ubuntu":
      return arm ? fromSums("https://cdimage.ubuntu.com/releases/noble/release", /desktop-arm64\.iso$/) : fromSums("https://releases.ubuntu.com/noble", /desktop-amd64\.iso$/);
    case "debian":
      return fromSums(`https://cdimage.debian.org/debian-cd/current/${arm ? "arm64" : "amd64"}/iso-cd`, /netinst\.iso$/);
    case "android":
      if (arm) throw new Error("Android x86 runs only on Intel and AMD servers.");
      // ponytail: Android-x86's last release (2020) has no checksum list; HTTPS only.
      return { url: "https://sourceforge.net/projects/android-x86/files/Release%209.0/android-x86_64-9.0-r2.iso/download", file: "android-x86_64-9.0-r2.iso", sha256: null, kind: "iso" };
    default:
      return null;
  }
}

async function download(image: Image, onProgress: (pct: number | null) => void) {
  await mkdir(CACHE, { recursive: true });
  const target = path.join(CACHE, image.file);
  if (existsSync(target)) return target;
  const response = await fetch(image.url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status})`);
  const total = Number(response.headers.get("content-length") ?? 0);
  const hash = createHash("sha256");
  let done = 0;
  let last = 0;
  const part = `${target}.part`;
  const body = Readable.fromWeb(response.body as never);
  body.on("data", (chunk: Buffer) => {
    hash.update(chunk);
    done += chunk.length;
    const pct = total ? Math.floor((done / total) * 100) : null;
    if (pct !== last) onProgress(pct);
    last = pct ?? 0;
  });
  await pipeline(body, createWriteStream(part));
  if (image.sha256 && hash.digest("hex") !== image.sha256) {
    await rm(part, { force: true });
    throw new Error("The download was damaged (checksum mismatch). Try again.");
  }
  await rename(part, target);
  return target;
}

export const OS_NAMES: Record<MachineOs, string> = { ubuntu: "Ubuntu", debian: "Debian", windows: "Windows 11", haos: "Home Assistant", android: "Android", other: "Other" };

function clamp(n: unknown, min: number, max: number) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) throw new Error("A number is missing.");
  return Math.min(max, Math.max(min, v));
}

/** Check the request, register it as pending, and build it in the background. */
export async function createMachine(input: NewMachine, host: { cpus: number; memoryMb: number }): Promise<Machine> {
  const name = String(input.name ?? "").trim().slice(0, 60);
  if (!name) throw new Error("Give the machine a name.");
  if (!(input.os in OS_NAMES)) throw new Error("Choose a system.");
  const cpus = clamp(input.cpus, 1, host.cpus);
  const memoryMb = clamp(input.memoryMb, 512, host.memoryMb);
  const diskGb = clamp(input.diskGb, 8, 4096);
  const network = input.network === "lan" ? "lan" : "nat";
  const lan = await lanDevice();
  if (network === "lan" && lan.blocked) throw new Error(lan.blocked);
  let iso: string | null = null;
  if (input.os === "windows" || input.os === "other") {
    if (!input.iso) throw new Error("Choose the ISO file in Files.");
    iso = (await resolvePathWithinFilesRoot({ inputPath: input.iso })).absolutePath;
    if (!existsSync(/* turbopackIgnore: true */ iso) || !(await stat(/* turbopackIgnore: true */ iso)).isFile()) throw new Error("That ISO file is not there.");
  }
  const id = domainId(name, await knownIds());
  const usb = (Array.isArray(input.usb) ? input.usb : []).filter((u) => /^[0-9a-f]{4}:[0-9a-f]{4}$/.test(u));
  const machine: Machine = {
    id, name, os: input.os, state: "creating", cpus, memoryMb, diskGb, autostart: !!input.autostart, network,
    mac: null, address: null, usb: [], cpuPct: 0, memPct: 0, uptimeSec: null, progress: { label: "Starting", pct: null }, error: null,
  };
  pending.set(id, machine);
  void build(machine, { iso, usb, lanDevice: lan.device }).catch((error: unknown) => {
    machine.state = "failed";
    machine.progress = null;
    machine.error = error instanceof Error ? error.message : String(error);
    logServerAction({ level: "error", layer: "system", action: "machines.create", status: "error", message: machine.error, meta: { id, os: input.os } });
  });
  return machine;
}

async function build(m: Machine, opts: { iso: string | null; usb: string[]; lanDevice: string | null }) {
  const dir = path.join(MACHINES_DIR, m.id);
  await mkdir(dir, { recursive: true });
  const disk = path.join(dir, "disk.qcow2");
  const arch = hostArch();
  const image = await imageFor(m.os, arch);
  let iso = opts.iso;
  if (image) {
    m.progress = { label: "Downloading", pct: 0 };
    const file = await download(image, (pct) => (m.progress = { label: "Downloading", pct }));
    if (image.kind === "qcow2.xz") {
      m.progress = { label: "Unpacking", pct: null };
      const raw = file.replace(/\.xz$/, "");
      if (!existsSync(raw)) await run("xz", ["-dk", file], { timeoutMs: 15 * 60_000 });
      await run("qemu-img", ["convert", "-O", "qcow2", raw, disk], { timeoutMs: 15 * 60_000 });
      await rm(raw, { force: true });
      await run("qemu-img", ["resize", disk, `${m.diskGb}G`], { timeoutMs: 60_000 });
    } else iso = file;
  }
  if (!existsSync(disk)) await run("qemu-img", ["create", "-f", "qcow2", disk, `${m.diskGb}G`], { timeoutMs: 60_000 });
  m.progress = { label: "Starting", pct: null };
  if (m.network === "nat") {
    await run("virsh", ["-c", "qemu:///system", "net-start", "default"]).catch(() => undefined);
    await run("virsh", ["-c", "qemu:///system", "net-autostart", "default"]).catch(() => undefined);
  }
  await defineXml(domainXml({ id: m.id, name: m.name, os: m.os, arch, cpus: m.cpus, memoryMb: m.memoryMb, disk, iso, network: m.network, lanDevice: opts.lanDevice, usb: opts.usb }));
  if (m.autostart) await run("virsh", ["-c", "qemu:///system", "autostart", m.id]);
  await run("virsh", ["-c", "qemu:///system", "start", m.id], { timeoutMs: 60_000 });
  pending.delete(m.id);
}

/** ISO files in Files (four folders deep, hidden folders skipped), for Windows and Other. */
export async function listIsos(): Promise<{ path: string; sizeGb: number }[]> {
  const { readdir } = await import("node:fs/promises");
  const root = (await resolvePathWithinFilesRoot({ allowEmpty: true })).rootPath;
  const out: { path: string; sizeGb: number }[] = [];
  async function walk(dir: string, depth: number) {
    if (depth > 4 || out.length >= 50) return;
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.name.startsWith(".") || e.name === "AppData") continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full, depth + 1);
      else if (e.isFile() && e.name.toLowerCase().endsWith(".iso")) out.push({ path: path.relative(root, full), sizeGb: Math.round(((await stat(full)).size / 1024 ** 3) * 10) / 10 });
    }
  }
  await walk(root, 0);
  return out;
}
