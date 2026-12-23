import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { isDhcpClientFor, leaveDhcpToNetworkManager } from "@/services/dbus-helper/ifupdown.mjs";

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ifupdown-"));
  await mkdir(path.join(dir, "interfaces.d"));
});

describe("Debian's own network setup", () => {
  it("stops asking for DHCP on that card only, and keeps the rest of the file", async () => {
    const file = path.join(dir, "interfaces");
    await writeFile(
      file,
      "auto lo\niface lo inet loopback\n\nallow-hotplug enp1s0\niface enp1s0 inet dhcp\n\thostname box\niface enp1s0 inet6 dhcp\niface enp1s0f1 inet dhcp\n# iface enp1s0 inet dhcp\n",
      { mode: 0o640 },
    );
    await leaveDhcpToNetworkManager("enp1s0", dir);
    const text = await readFile(file, "utf8");
    expect(text).toMatch(/^# .*Homeio.*\niface enp1s0 inet manual\n\thostname box\niface enp1s0 inet6 dhcp\niface enp1s0f1 inet dhcp\n# iface enp1s0 inet dhcp\n$/m);
    expect(text.startsWith("auto lo\niface lo inet loopback\n\nallow-hotplug enp1s0\n")).toBe(true);
    expect((await stat(file)).mode & 0o777).toBe(0o640);
  });

  it("covers interfaces.d", async () => {
    const file = path.join(dir, "interfaces.d", "eth0");
    await writeFile(file, "auto eth0\niface eth0 inet dhcp\n");
    await leaveDhcpToNetworkManager("eth0", dir);
    expect(await readFile(file, "utf8")).toContain("iface eth0 inet manual");
  });

  it("does not touch a static card or a bridge, nor fail without ifupdown", async () => {
    const file = path.join(dir, "interfaces");
    const text = "iface eth0 inet static\n\taddress 10.0.0.2/24\niface br0 inet dhcp\n\tbridge_ports eth0\n";
    await writeFile(file, text);
    await leaveDhcpToNetworkManager("eth0", dir);
    expect(await readFile(file, "utf8")).toBe(text);
    await expect(leaveDhcpToNetworkManager("eth0", path.join(dir, "missing"))).resolves.toBeUndefined();
  });
});

describe("which DHCP client to stop", () => {
  const dhclient = "dhclient\0-4\0-v\0-i\0-pf\0/run/dhclient.eth0.pid\0eth0\0";
  it("finds the one running for this card", () => {
    expect(isDhcpClientFor("dhclient", dhclient, "eth0")).toBe(true);
    expect(isDhcpClientFor("dhcpcd", "dhcpcd: eth0 [ip4]\0", "eth0")).toBe(true);
  });
  it("leaves other cards, IPv6, NetworkManager's own client and other programs alone", () => {
    expect(isDhcpClientFor("dhclient", dhclient, "eth1")).toBe(false);
    expect(isDhcpClientFor("dhclient", "dhclient\0-6\0eth0\0", "eth0")).toBe(false);
    expect(isDhcpClientFor("dhclient", "dhclient\0-sf\0/usr/libexec/nm-dhcp-helper\0eth0\0", "eth0")).toBe(false);
    expect(isDhcpClientFor("tcpdump", "tcpdump\0-i\0eth0\0", "eth0")).toBe(false);
  });
});
