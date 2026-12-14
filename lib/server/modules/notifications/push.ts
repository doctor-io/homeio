import "server-only";

import { randomUUID } from "node:crypto";
import { logServerAction } from "@/lib/server/logging/logger";
import { quietNow } from "@/lib/server/modules/notifications/quiet-hours";
import { serverName } from "@/lib/server/modules/notifications/server-name";
import { accountToken, readAccount, relayCall } from "@/lib/server/modules/remote-access/service";
import { openSecret, readSetting, sealSecret, writeSetting } from "@/lib/server/modules/system/settings-store";
import type { NotificationRecord, PushDevice, PushStatus } from "@/lib/shared/contracts/notifications";

/**
 * Premium push: each new alert goes to the phones that turned it on, through
 * homeio.me (POST /relay/push), which checks the plan and hands it to Firebase.
 * The Firebase key never lives here. With showContent off, only "New alert on
 * <server>" leaves this server. Same rules as email: quiet hours hold it back.
 */

type Stored = PushDevice & { token: string };

const MAX_DEVICES = 10;
const TOKEN = /^[\w:-]{20,4096}$/;

export class PushError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

async function readAll(): Promise<Stored[]> {
  const plain = openSecret(await readSetting("pushDevicesSecret"));
  if (!plain) return [];
  try {
    return JSON.parse(plain) as Stored[];
  } catch {
    return [];
  }
}

const saveAll = (list: Stored[]) => writeSetting("pushDevicesSecret", sealSecret(list.length ? JSON.stringify(list) : null));
const view = ({ token: _token, ...device }: Stored): PushDevice => device;

export async function readPushStatus(): Promise<PushStatus> {
  const [account, devices] = await Promise.all([readAccount(), readAll()]);
  return { plan: account ? (account.status === "expired" ? "expired" : account.status) : "none", devices: devices.map(view) };
}

/** The phone sends its Firebase token; the same token again updates that phone. */
export async function registerDevice(input: { token?: unknown; name?: unknown; showContent?: unknown }): Promise<PushDevice> {
  const token = String(input.token ?? "");
  if (!TOKEN.test(token)) throw new PushError("This phone sent no push token");
  const name = String(input.name ?? "").trim().slice(0, 60) || "Phone";
  const list = await readAll();
  const found = list.find((d) => d.token === token);
  const device: Stored = found
    ? { ...found, name, showContent: input.showContent === undefined ? found.showContent : input.showContent === true }
    : { id: randomUUID(), token, name, showContent: input.showContent !== false, createdAt: new Date().toISOString(), lastPushAt: null };
  if (!found && list.length >= MAX_DEVICES) throw new PushError(`At most ${MAX_DEVICES} phones get push`);
  await saveAll(found ? list.map((d) => (d.id === found.id ? device : d)) : [...list, device]);
  return view(device);
}

export async function updateDevice(id: string, input: { showContent?: unknown }): Promise<PushDevice> {
  const list = await readAll();
  const device = list.find((d) => d.id === id);
  if (!device) throw new PushError("This phone no longer gets push", 404);
  device.showContent = input.showContent === true;
  await saveAll(list);
  return view(device);
}

export async function removeDevice(id: string) {
  const list = await readAll();
  await saveAll(list.filter((d) => d.id !== id));
}

/** What one phone gets for one alert. */
export function pushMessage(device: Pick<Stored, "token" | "showContent">, n: Pick<NotificationRecord, "title" | "body">, server = serverName()) {
  return device.showContent
    ? { token: device.token, title: n.title, body: n.body, server }
    : { token: device.token, title: `New alert on ${server}`, body: "Open Homeio to see it.", server };
}

/** Sends to these phones; drops the ones Firebase says are gone. Throws PushError when homeio.me refuses. */
async function send(devices: Stored[], n: Pick<NotificationRecord, "title" | "body">) {
  const token = await accountToken();
  if (!token) throw new PushError("Sign in to homeio.me first", 402);
  const messages = devices.map((d) => pushMessage(d, n));
  const { status, body } = await relayCall("/relay/push", { method: "POST", body: JSON.stringify({ messages }) }, token);
  if (status === 402) throw new PushError("Push needs Homeio Premium", 402);
  if (status === 401) throw new PushError("Sign in to homeio.me again", 402);
  if (status !== 200) throw new PushError(typeof body.error === "string" ? body.error : "homeio.me could not send it", 502);
  const gone = new Set(Array.isArray(body.gone) ? (body.gone as string[]) : []);
  const now = new Date().toISOString();
  const sentTo = new Set(devices.map((d) => d.token));
  const list = await readAll();
  await saveAll(list.filter((d) => !gone.has(d.token)).map((d) => (sentTo.has(d.token) ? { ...d, lastPushAt: now } : d)));
}

export async function sendTestPush(id: string) {
  const device = (await readAll()).find((d) => d.id === id);
  if (!device) throw new PushError("This phone no longer gets push", 404);
  await send([device], { title: "Homeio test", body: `Push from ${serverName()} works. Alerts will arrive here.` });
}

/** Called for every new notification; never throws. */
export async function dispatchPush(notification: NotificationRecord) {
  try {
    const devices = await readAll();
    if (devices.length === 0) return;
    if (await quietNow(notification.kind)) return;
    await send(devices, notification);
  } catch (error) {
    logServerAction({ level: "warn", layer: "service", action: "notifications.push.failed", status: "error", error });
  }
}
