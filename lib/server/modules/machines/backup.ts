import "server-only";

import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { logServerAction } from "@/lib/server/logging/logger";
import { run } from "@/lib/server/platform/process";
import { defineXml, lanDevice, MACHINES_DIR } from "./libvirt";

/**
 * Machines in a backup, the way Proxmox's snapshot mode does it: a running
 * machine is copied at one point in time by QEMU itself (`virsh backup-begin`),
 * with the guest's filesystems frozen for that instant when its agent answers,
 * so the copy is consistent and the machine never stops. Its definition, UEFI
 * variables and TPM state go with it; a restore puts the folder back and
 * `adoptRestoredMachines` defines it again on the new server.
 */

const virsh = (args: string[], timeoutMs = 60_000) => run("virsh", ["-c", "qemu:///system", ...args], { timeoutMs, maxBuffer: 8 * 1024 * 1024 }).then((r) => r.stdout);
const pick = (xml: string, re: RegExp) => re.exec(xml)?.[1] ?? null;
const SWTPM_DIR = "/var/lib/libvirt/swtpm";

async function libvirtAnswers() {
  return virsh(["version"], 10_000).then(() => true, () => false);
}

async function homeioDomains() {
  return (await virsh(["list", "--all", "--name"])).split("\n").map((s) => s.trim()).filter((s) => s.startsWith("homeio-"));
}

/** The machine's disk and its target name ("vda", "sda") from its XML. */
function mainDisk(xml: string) {
  const block = /<disk type='file' device='disk'>[\s\S]*?<\/disk>/.exec(xml)?.[0] ?? "";
  return { file: pick(block, /<source file='([^']+)'/), dev: pick(block, /<target dev='([^']+)'/) };
}

async function waitForJob(id: string) {
  // A 30 GB disk is minutes; give up after an hour rather than hang the backup.
  for (let i = 0; i < 1800; i += 1) {
    const info = await virsh(["domjobinfo", id], 10_000).catch(() => "");
    if (!/Job type:\s+(Unbounded|Bounded)/.test(info)) break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  const done = await virsh(["domjobinfo", id, "--completed"], 10_000).catch(() => "");
  if (/Job type:\s+Failed/.test(done)) throw new Error(`The copy of ${id} failed.`);
}

/** Copies every Homeio machine into `target/<id>/`; returns their ids. Nothing to do without libvirt. */
export async function stageMachines(target: string): Promise<string[]> {
  if (!existsSync(MACHINES_DIR) || !(await libvirtAnswers())) return [];
  const staged: string[] = [];
  for (const id of await homeioDomains()) {
    const dir = path.join(target, id);
    await mkdir(dir, { recursive: true });
    // QEMU runs as its own user and writes the running copy itself: it has to
    // get through the work folder (created private) down to this one.
    await chmod(path.dirname(target), 0o755);
    await chmod(target, 0o755);
    await chmod(dir, 0o777);
    const xml = await virsh(["dumpxml", "--inactive", id]);
    await writeFile(path.join(dir, "domain.xml"), xml);
    const running = (await virsh(["domstate", id])).trim() === "running";
    const autostart = /Autostart:\s+enable/.test(await virsh(["dominfo", id]));
    await writeFile(path.join(dir, "meta.json"), JSON.stringify({ autostart, running }));

    const nvram = pick(xml, /<nvram[^>]*>([^<]+)<\/nvram>/);
    if (nvram && existsSync(/* turbopackIgnore: true */ nvram)) await cp(nvram, path.join(dir, "nvram.fd"));
    const uuid = pick(xml, /<uuid>([^<]+)<\/uuid>/);
    if (uuid && existsSync(path.join(SWTPM_DIR, uuid))) await cp(path.join(SWTPM_DIR, uuid), path.join(dir, "tpm"), { recursive: true });

    const disk = mainDisk(xml);
    if (!disk.file || !disk.dev) continue;
    const out = path.join(dir, "disk.qcow2");
    if (running) {
      // Only disks: interfaces have a <target dev> too.
      const others = [...xml.matchAll(/<disk [^>]*>[\s\S]*?<target dev='([^']+)'/g)].map((m) => m[1]).filter((d) => d !== disk.dev);
      const job = `<domainbackup><disks><disk name='${disk.dev}' type='file'><target file='${out}'/><driver type='qcow2'/></disk>${others.map((d) => `<disk name='${d}' backup='no'/>`).join("")}</disks></domainbackup>`;
      const jobFile = path.join(dir, "backup-job.xml");
      await writeFile(jobFile, job);
      // Freeze for the instant the copy starts; the agent may be absent, which only makes it crash-consistent.
      const frozen = await virsh(["domfsfreeze", id], 15_000).then(() => true, () => false);
      try {
        await virsh(["backup-begin", id, jobFile]);
      } finally {
        if (frozen) await virsh(["domfsthaw", id], 15_000).catch(() => undefined);
      }
      await waitForJob(id);
      await rm(jobFile, { force: true });
    } else {
      await cp(disk.file, out);
    }
    staged.push(id);
  }
  return staged;
}

/**
 * After a restore: a folder under machines/ with a domain.xml that libvirt does
 * not know is a machine from the backup. Define it here, on this server's
 * network card, with its UEFI and TPM state, and start it if it started by itself.
 */
export async function adoptRestoredMachines() {
  if (!existsSync(MACHINES_DIR) || !(await libvirtAnswers())) return;
  const known = new Set(await homeioDomains());
  for (const entry of await readdir(MACHINES_DIR, { withFileTypes: true })) {
    const dir = path.join(MACHINES_DIR, entry.name);
    const xmlFile = path.join(dir, "domain.xml");
    if (!entry.isDirectory() || entry.name.startsWith(".") || known.has(entry.name) || !existsSync(xmlFile)) continue;
    try {
      let xml = await readFile(xmlFile, "utf8");
      const disk = mainDisk(xml);
      if (disk.file) xml = xml.replace(`<source file='${disk.file}'`, `<source file='${path.join(dir, "disk.qcow2")}'`);
      const lan = (await lanDevice()).device;
      if (lan) xml = xml.replace(/(<interface type='direct'>[\s\S]*?<source dev=')[^']*(')/, `$1${lan}$2`);
      const nvram = pick(xml, /<nvram[^>]*>([^<]+)<\/nvram>/);
      if (nvram && existsSync(path.join(dir, "nvram.fd"))) {
        await mkdir(path.dirname(nvram), { recursive: true });
        await cp(path.join(dir, "nvram.fd"), nvram);
      }
      const uuid = pick(xml, /<uuid>([^<]+)<\/uuid>/);
      if (uuid && existsSync(path.join(dir, "tpm"))) await cp(path.join(dir, "tpm"), path.join(SWTPM_DIR, uuid), { recursive: true });
      if (/<interface type='network'>/.test(xml)) {
        await virsh(["net-start", "default"]).catch(() => undefined);
        await virsh(["net-autostart", "default"]).catch(() => undefined);
      }
      await defineXml(xml);
      const meta = JSON.parse(await readFile(path.join(dir, "meta.json"), "utf8").catch(() => "{}")) as { autostart?: boolean };
      if (meta.autostart) {
        await virsh(["autostart", entry.name]);
        await virsh(["start", entry.name]).catch(() => undefined);
      }
      for (const f of ["domain.xml", "meta.json", "nvram.fd", "tpm"]) await rm(path.join(/* turbopackIgnore: true */ dir, f), { recursive: true, force: true });
      logServerAction({ layer: "system", action: "machines.adopt", status: "success", message: `Machine ${entry.name} restored`, meta: { id: entry.name } });
    } catch (error) {
      logServerAction({ level: "error", layer: "system", action: "machines.adopt", status: "error", message: error instanceof Error ? error.message : String(error), meta: { id: entry.name } });
    }
  }
}
