import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendMail, store, quiet } = vi.hoisted(() => ({
  sendMail: vi.fn(async () => ({})),
  store: { smtpJson: {} as unknown, smtpPasswordSecret: null as string | null },
  quiet: { now: false },
}));

vi.mock("server-only", () => ({}));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));
vi.mock("@/lib/server/modules/notifications/quiet-hours", () => ({ quietNow: async () => quiet.now }));
vi.mock("@/lib/server/modules/system/settings-store", () => ({
  readSetting: async (k: keyof typeof store) => store[k],
  writeSetting: async (k: keyof typeof store, v: never) => void (store[k] = v),
  openSecret: (s: string | null) => s,
  sealSecret: (s: string | null) => s,
}));

import { dispatchEmail, emailFailure, writeSmtp } from "@/lib/server/modules/notifications/email";
import { serverName } from "@/lib/server/modules/notifications/server-name";

const alert = { id: "1", title: "Jellyfin stopped", body: "Restarted it.", kind: "error" as const, category: "apps" as const, read: false, createdAt: "" };

describe("email", () => {
  beforeEach(() => {
    sendMail.mockClear();
    quiet.now = false;
  });

  it("sends alerts to the Send as address", async () => {
    await writeSmtp({ host: "smtp.example.com", from: "Homeio <me@example.com>", username: "me", password: "pw" });
    await dispatchEmail(alert);
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: "Homeio <me@example.com>", text: "Restarted it." }));
  });

  it("holds back in quiet hours and when alerts are off", async () => {
    quiet.now = true;
    await dispatchEmail(alert);
    quiet.now = false;
    await writeSmtp({ host: "smtp.example.com", from: "me@example.com", alerts: false });
    await dispatchEmail(alert);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("refuses a Send as without an address", async () => {
    await expect(writeSmtp({ host: "smtp.example.com", from: "Homeio" })).rejects.toThrow("email address");
  });

  it("explains a TLS setting that does not match the port", () => {
    expect(emailFailure("A053B1AE:error:0A00010B:SSL routines:tls_validate_record_header:wrong version number:tlsany_meth.c:77:\n")).toMatch(/does not use TLS/);
    expect(emailFailure("Error upgrading connection with STARTTLS: 502 5.5.1 Command not implemented")).toMatch(/does not offer STARTTLS/);
    expect(emailFailure("connect ECONNREFUSED 10.0.0.2:2525")).toBe("Could not send: connect ECONNREFUSED 10.0.0.2:2525");
  });

  it("signs alerts with a readable name, not a container id", () => {
    expect(serverName("3eba7457a3c0")).toBe("Homeio");
    expect(serverName("nas.local")).toBe("nas");
    expect(serverName("homeio-box")).toBe("homeio-box");
  });
});
