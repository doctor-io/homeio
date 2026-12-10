import "server-only";

import { randomUUID } from "node:crypto";
import dgram from "node:dgram";
import { eq } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { settings } from "@/lib/server/db/schema";
import type { WakeDevice } from "@/lib/shared/contracts/system";

/**
 * "Wake PC" on the phone: Homeio, which is always on, sends the Wake-on-LAN
 * magic packet to a computer on the same network. The computers are saved by
 * name and MAC address in Settings › Power.
 *
 * ponytail: one broadcast to 255.255.255.255:9. A Docker install on a bridge
 * network cannot reach the LAN's broadcast; it needs host networking.
 */

const MAC = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;
const MAX_DEVICES = 20;

export class WakeError extends Error {}

/** "AA-BB-cc:dd…" → "aa:bb:cc:dd:ee:ff", or null when it is not a MAC address. */
export function normalizeMac(input: string): string | null {
  const trimmed = input.trim();
  if (MAC.test(trimmed)) return trimmed.toLowerCase().replace(/-/g, ":");
  if (/^[0-9a-f]{12}$/i.test(trimmed)) return trimmed.toLowerCase().match(/../g)!.join(":");
  return null;
}

/** Six 0xFF bytes, then the MAC sixteen times: what a network card listens for. */
export function magicPacket(mac: string): Buffer {
  const bytes = Buffer.from(mac.replace(/:/g, ""), "hex");
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => bytes)]);
}

function parse(raw: unknown): WakeDevice[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (d): d is WakeDevice => d && typeof d.id === "string" && typeof d.name === "string" && typeof d.mac === "string",
  );
}

export async function listWakeDevices(): Promise<WakeDevice[]> {
  const [row] = await db.select({ devices: settings.wakeDevicesJson }).from(settings).limit(1);
  return parse(row?.devices);
}

async function save(devices: WakeDevice[]) {
  await db
    .insert(settings)
    .values({ id: "singleton", wakeDevicesJson: devices })
    .onConflictDoUpdate({ target: settings.id, set: { wakeDevicesJson: devices, updatedAt: new Date() } });
}

export async function addWakeDevice(input: { name: string; mac: string }): Promise<WakeDevice> {
  const name = input.name.trim().slice(0, 60);
  const mac = normalizeMac(input.mac);
  if (!name) throw new WakeError("Give it a name");
  if (!mac) throw new WakeError("That is not a MAC address, like 3c:7c:3f:1a:2b:4d");
  const devices = await listWakeDevices();
  if (devices.length >= MAX_DEVICES) throw new WakeError(`Up to ${MAX_DEVICES} computers`);
  if (devices.some((d) => d.mac === mac)) throw new WakeError("That computer is already saved");
  const device = { id: randomUUID(), name, mac };
  await save([...devices, device]);
  return device;
}

export async function removeWakeDevice(id: string) {
  await save((await listWakeDevices()).filter((d) => d.id !== id));
}

export async function wakeDevice(id: string): Promise<WakeDevice> {
  const device = (await listWakeDevices()).find((d) => d.id === id);
  if (!device) throw new WakeError("No such computer");
  const socket = dgram.createSocket("udp4");
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(() => {
        socket.setBroadcast(true);
        socket.send(magicPacket(device.mac), 9, "255.255.255.255", (error) => (error ? reject(error) : resolve()));
      });
    });
  } finally {
    socket.close();
  }
  return device;
}
