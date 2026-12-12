import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const passwd = vi.fn();
const stored = vi.fn();

vi.mock("node:fs/promises", () => ({ readFile: async () => passwd() }));
vi.mock("@/lib/server/modules/system/settings-store", () => ({
  readSetting: async () => stored(),
  writeSetting: async () => undefined,
}));
vi.mock("@/lib/server/modules/system/update-service", () => ({ isContainerRuntime: () => false }));

import { parsePasswd, resolveTerminalTarget } from "@/lib/server/modules/terminal/account";

const PASSWD = [
  "root:x:0:0:root:/root:/bin/bash",
  "daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin",
  "postgres:x:110:118::/var/lib/postgresql:/bin/bash",
  "zoe:x:1001:1001::/home/zoe:/bin/zsh",
  "ahmed:x:1000:1000:Ahmed:/home/ahmed:/bin/bash",
  "nobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin",
  "backup:x:1002:1002::/home/backup:/usr/sbin/nologin",
].join("\n");

describe("parsePasswd", () => {
  it("keeps root and people's accounts that can sign in, root first", () => {
    expect(parsePasswd(PASSWD).map((entry) => entry.name)).toEqual(["root", "ahmed", "zoe"]);
  });
});

describe("resolveTerminalTarget", () => {
  beforeEach(() => {
    passwd.mockReturnValue(PASSWD);
    vi.spyOn(os, "platform").mockReturnValue("linux");
    vi.spyOn(os, "userInfo").mockReturnValue({ username: "root" } as os.UserInfo<string>);
    vi.spyOn(process, "getuid").mockReturnValue(0);
    delete process.env.HOMEIO_TERMINAL_USER;
  });
  afterEach(() => vi.restoreAllMocks());

  it("keeps the account Homeio runs as when none was picked", async () => {
    stored.mockReturnValue(null);
    expect(await resolveTerminalTarget()).toEqual({ kind: "service" });
  });

  it("opens the picked account", async () => {
    stored.mockReturnValue("ahmed");
    expect(await resolveTerminalTarget()).toMatchObject({ kind: "account", account: { name: "ahmed", home: "/home/ahmed" } });
  });

  it("uses the installer's account until one is picked", async () => {
    stored.mockReturnValue(null);
    process.env.HOMEIO_TERMINAL_USER = "zoe";
    expect(await resolveTerminalTarget()).toMatchObject({ kind: "account", account: { name: "zoe" } });
  });

  it("opens nothing, not root, when the picked account is gone", async () => {
    stored.mockReturnValue("removed");
    expect(await resolveTerminalTarget()).toEqual({ kind: "missing", name: "removed" });
  });
});
