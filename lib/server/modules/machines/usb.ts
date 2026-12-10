import "server-only";

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { UsbDevice } from "@/lib/shared/contracts/machines";

const SYS = "/sys/bus/usb/devices";

const read = (dir: string, file: string) => readFile(path.join(dir, file), "utf8").then((s) => s.trim(), () => "");

/** A short kind for the sticks people give to Home Assistant; otherwise the maker. */
export function usbKind(name: string, maker: string) {
  const s = `${name} ${maker}`.toLowerCase();
  if (/zigbee|conbee|skyconnect|zbt-1|sonoff|cc2652|efr32/.test(s)) return "Zigbee stick";
  if (/z-wave|zwave|z-stick|zooz|aeotec/.test(s)) return "Z-Wave stick";
  if (/bluetooth/.test(s)) return "Bluetooth";
  return maker || "USB device";
}

/** Block devices under a USB device, like "sdb", found by walking its sysfs tree. */
async function blockNames(dir: string, depth = 0): Promise<string[]> {
  if (depth > 6) return [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    if (e.name === "block") out.push(...(await readdir(path.join(dir, e.name)).catch(() => [])));
    else if (e.isDirectory() && !e.isSymbolicLink() && /^(\d|host|target|port)/.test(e.name)) out.push(...(await blockNames(path.join(dir, e.name), depth + 1)));
  }
  return out;
}

/** USB devices plugged into this server, without hubs. */
export async function listUsb(): Promise<UsbDevice[]> {
  const names = await readdir(SYS).catch(() => [] as string[]);
  const mounts = await readFile("/proc/mounts", "utf8").catch(() => "");
  const out: UsbDevice[] = [];
  for (const entry of names) {
    if (entry.includes(":") || entry.startsWith("usb")) continue; // interfaces and root hubs
    const dir = path.join(SYS, entry);
    const [vendor, product, cls, name, maker] = await Promise.all([read(dir, "idVendor"), read(dir, "idProduct"), read(dir, "bDeviceClass"), read(dir, "product"), read(dir, "manufacturer")]);
    if (!vendor || !product || cls === "09") continue;
    const blocks = await blockNames(dir);
    const mounted = blocks.find((b) => new RegExp(`^/dev/${b}\\d*\\s`, "m").test(mounts));
    const label = name || `${vendor}:${product}`;
    out.push({
      id: `${vendor.toLowerCase()}:${product.toLowerCase()}`,
      name: maker && name && !name.toLowerCase().includes(maker.toLowerCase().split(" ")[0]) ? `${maker} ${name}` : label,
      meta: `${usbKind(name, maker)} · USB port ${entry}`,
      busy: mounted ? "Open in Files: eject it there to give it" : null,
    });
  }
  return out;
}
