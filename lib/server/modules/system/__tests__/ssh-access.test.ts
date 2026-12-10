import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({ state: { connected: false, valid: true } }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/modules/system/update-service", () => ({ isContainerRuntime: () => false }));
vi.mock("@/lib/server/modules/integrations/tailscale-status", () => ({ getLocalTailscaleStatus: async () => ({ connected: state.connected }) }));
vi.mock("@/lib/server/platform/ssh", () => ({
  validate: async () => {
    if (!state.valid) throw new Error("bad line 3");
  },
  reload: vi.fn(async () => undefined),
}));
vi.mock("node:fs/promises", async (real) => {
  const fs = await real<typeof import("node:fs/promises")>();
  // sshd_config with the Include line, in a temp folder.
  return { ...fs, readFile: (file: string, enc: BufferEncoding) => (file === "/etc/ssh/sshd_config" ? Promise.resolve("Include /etc/ssh/sshd_config.d/*.conf\n") : fs.readFile(file, enc)), access: (file: string, mode: number) => (file === "/etc/ssh/sshd_config" ? Promise.resolve() : fs.access(file, mode)) };
});

let dropIn = "";

describe("SSH on the tailnet only", () => {
  beforeEach(async () => {
    dropIn = path.join(await mkdtemp(path.join(os.tmpdir(), "ssh-")), "homeio.conf");
    process.env.HOMEIO_SSH_DROP_IN = dropIn;
    vi.resetModules();
    state.connected = false;
    state.valid = true;
  });

  it("refuses without Tailscale, so nobody is locked out", async () => {
    const { setTailnetOnly } = await import("@/lib/server/modules/system/ssh-access");
    await expect(setTailnetOnly(true)).rejects.toThrow("Connect Tailscale first");
  });

  it("writes the drop-in, and removes it again if sshd refuses it", async () => {
    state.connected = true;
    const { setTailnetOnly, DROP_IN_TEXT } = await import("@/lib/server/modules/system/ssh-access");
    expect((await setTailnetOnly(true)).tailnetOnly).toBe(true);
    expect(await readFile(dropIn, "utf8")).toBe(DROP_IN_TEXT);
    expect((await setTailnetOnly(false)).tailnetOnly).toBe(false);

    state.valid = false;
    await expect(setTailnetOnly(true)).rejects.toThrow("sshd refused");
    await expect(readFile(dropIn, "utf8")).rejects.toThrow();
    await writeFile(dropIn, "").catch(() => undefined);
  });
});
