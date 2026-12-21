import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const run = vi.fn();
const isAvailable = vi.fn(async () => true);
vi.mock("@/lib/server/platform/process", () => ({ run: (...args: unknown[]) => run(...args) }));
vi.mock("@/lib/server/platform/systemd", () => ({ isAvailable: () => isAvailable() }));

import { letShareLoginsWrite, syncSambaLogin } from "@/lib/server/modules/files/samba-login";

function getentAnswers(line: string | null) {
  run.mockImplementation(async (binary: string) => {
    if (binary === "getent") return line ? { stdout: `${line}\n`, stderr: "", exitCode: 0 } : { stdout: "", stderr: "", exitCode: 2 };
    return { stdout: "", stderr: "", exitCode: 0 };
  });
}

const calls = () => run.mock.calls.map(([binary, args]) => `${binary} ${(args as string[]).join(" ")}`);

describe("syncSambaLogin", () => {
  beforeEach(() => {
    run.mockReset();
    isAvailable.mockResolvedValue(true);
  });

  it("creates a no-login account and gives Samba the password through stdin", async () => {
    getentAnswers(null);
    await syncSambaLogin("cameron", "s3cret pw");
    expect(calls()).toEqual([
      "getent passwd cameron",
      "useradd --system --no-create-home --shell /usr/sbin/nologin --comment Homeio share login cameron",
      "groupadd -f -r homeio-share",
      "usermod -aG homeio-share cameron",
      "smbpasswd -a -s cameron",
      "smbpasswd -e cameron",
    ]);
    const smbpasswd = run.mock.calls.find(([, args]) => (args as string[])[0] === "-a");
    expect(smbpasswd?.[2]).toMatchObject({ input: "s3cret pw\ns3cret pw\n" });
    expect(JSON.stringify(smbpasswd?.[1])).not.toContain("s3cret");
  });

  it("reuses an existing person's account", async () => {
    getentAnswers("cameron:x:1000:1000:Cameron:/home/cameron:/bin/bash");
    await syncSambaLogin("cameron", "pw");
    expect(calls()).toEqual([
      "getent passwd cameron",
      "groupadd -f -r homeio-share",
      "usermod -aG homeio-share cameron",
      "smbpasswd -a -s cameron",
      "smbpasswd -e cameron",
    ]);
  });

  it("never gives a system account like root a Samba password", async () => {
    getentAnswers("root:x:0:0:root:/root:/bin/bash");
    await syncSambaLogin("root", "pw");
    expect(calls()).toEqual(["getent passwd root"]);
  });

  it("updates the account it created earlier", async () => {
    getentAnswers("cameron:x:998:998:Homeio share login:/home/cameron:/usr/sbin/nologin");
    await syncSambaLogin("cameron", "pw");
    expect(calls()).toContain("smbpasswd -a -s cameron");
  });

  it("does nothing without systemd (Docker)", async () => {
    isAvailable.mockResolvedValue(false);
    await syncSambaLogin("cameron", "pw");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("letShareLoginsWrite", () => {
  beforeEach(() => {
    run.mockReset();
    isAvailable.mockResolvedValue(true);
  });

  // The top folder's default ACL means "done": set last, a restart in the middle of a big drive starts it over.
  it("gives the share group write on what is there, then on what comes later", async () => {
    run.mockResolvedValue({ stdout: "# file: /DATA/Media\nuser::rwx\n", stderr: "", exitCode: 0 });
    await letShareLoginsWrite("/DATA/Media");
    expect(calls()).toEqual([
      "groupadd -f -r homeio-share",
      "getfacl -p /DATA/Media",
      "setfacl -R -m g:homeio-share:rwX /DATA/Media",
      "setfacl -R -m d:g:homeio-share:rwX /DATA/Media",
    ]);
  });

  it("does not walk a folder that already has it", async () => {
    run.mockResolvedValue({ stdout: "default:group:homeio-share:rwx\n", stderr: "", exitCode: 0 });
    await letShareLoginsWrite("/DATA/Media");
    expect(calls().some((call) => call.startsWith("setfacl"))).toBe(false);
  });
});
