import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { domainId, domainXml, parseDomainXml, parseDomIfAddr, parseDomStats } from "../domain-xml";
import { usbKind } from "../usb";

const haos = {
  id: "homeio-home-assistant",
  name: "Home Assistant",
  os: "haos" as const,
  arch: "x86_64" as const,
  cpus: 2,
  memoryMb: 4096,
  disk: "/data/machines/homeio-home-assistant/disk.qcow2",
  iso: null,
  network: "lan" as const,
  lanDevice: "enp1s0",
  usb: ["10c4:ea60"],
};

describe("domain XML", () => {
  it("gives Home Assistant its own address, the stick, and no secure boot", () => {
    const xml = domainXml(haos);
    expect(xml).toContain("<interface type='direct'><source dev='enp1s0' mode='bridge'/><model type='virtio'/>");
    expect(xml).toContain("<source startupPolicy='optional'><vendor id='0x10c4'/><product id='0xea60'/>");
    expect(xml).toContain("<feature enabled='no' name='secure-boot'/>");
    expect(xml).toContain("listen='127.0.0.1'");
    expect(xml).not.toContain("<tpm");
  });

  it("gives Windows a TPM, secure boot, SATA disk and e1000e", () => {
    const xml = domainXml({ ...haos, os: "windows", network: "nat", iso: "/data/Win11.iso", usb: [] });
    expect(xml).toContain("<tpm model='tpm-crb'>");
    expect(xml).toContain("name='enrolled-keys'");
    expect(xml).toContain("bus='sata'");
    expect(xml).toContain("<source network='default'/><model type='e1000e'/>");
    expect(xml).toContain("<boot dev='cdrom'/>");
  });

  it("uses the virt machine and SCSI CD on ARM", () => {
    const xml = domainXml({ ...haos, arch: "aarch64", iso: "/x.iso" });
    expect(xml).toContain("machine='virt'");
    expect(xml).toContain("bus='scsi'");
    expect(xml).not.toContain("<apic/>");
  });

  it("reads back what libvirt dumps (KiB, single quotes, extra elements)", () => {
    const dumped = `<domain type='kvm' id='3'>
  <name>homeio-home-assistant</name>
  <title>Home &amp; Garden</title>
  <description>{&quot;os&quot;:&quot;haos&quot;}</description>
  <memory unit='KiB'>4194304</memory>
  <vcpu placement='static'>2</vcpu>
  <devices>
    <disk type='file' device='disk'>
      <driver name='qemu' type='qcow2' discard='unmap'/>
      <source file='/data/machines/homeio-home-assistant/disk.qcow2' index='1'/>
    </disk>
    <interface type='direct'>
      <mac address='52:54:00:3a:9c:e1'/>
      <source dev='enp1s0' mode='bridge'/>
    </interface>
    <graphics type='vnc' port='5900' autoport='yes' listen='127.0.0.1'>
    <hostdev mode='subsystem' type='usb' managed='yes'>
      <source startupPolicy='optional'>
        <vendor id='0x10C4'/>
        <product id='0xea60'/>
      </source>
    </hostdev>
  </devices>
</domain>`;
    expect(parseDomainXml(dumped, "homeio-home-assistant")).toEqual({
      name: "Home & Garden",
      os: "haos",
      cpus: 2,
      memoryMb: 4096,
      disk: "/data/machines/homeio-home-assistant/disk.qcow2",
      network: "lan",
      mac: "52:54:00:3a:9c:e1",
      usb: ["10c4:ea60"],
      vncPort: 5900,
    });
  });

  it("treats a machine made elsewhere as Other on NAT, off without a VNC port", () => {
    const parsed = parseDomainXml("<domain><description>my vm</description><memory unit='KiB'>1048576</memory><vcpu>1</vcpu><interface type='network'></interface><graphics type='vnc' port='-1'/></domain>", "old");
    expect(parsed).toMatchObject({ name: "old", os: "other", network: "nat", vncPort: null, memoryMb: 1024 });
  });
});

describe("virsh output", () => {
  it("parses domstats blocks", () => {
    const stats = parseDomStats("Domain: 'a'\n  state.state=1\n  cpu.time=500\n\nDomain: 'b'\n  state.state=5\n");
    expect(stats.get("a")).toEqual({ "state.state": "1", "cpu.time": "500" });
    expect(stats.get("b")?.["state.state"]).toBe("5");
  });

  it("picks the first non-loopback IPv4", () => {
    expect(parseDomIfAddr(" lo  00:00  ipv4  127.0.0.1/8\n enp0s18  52:54  ipv4  192.168.1.42/24\n")).toBe("192.168.1.42");
    expect(parseDomIfAddr("")).toBeNull();
  });

  it("makes unique domain names", () => {
    expect(domainId("Home Assistant", [])).toBe("homeio-home-assistant");
    expect(domainId("Home Assistant", ["homeio-home-assistant"])).toBe("homeio-home-assistant-2");
    expect(domainId("Été ☀", [])).toBe("homeio-ete");
  });

  it("names the sticks people give to Home Assistant", () => {
    expect(usbKind("Sonoff Zigbee 3.0 USB Dongle Plus", "ITead")).toBe("Zigbee stick");
    expect(usbKind("Z-Stick Gen7", "Aeotec")).toBe("Z-Wave stick");
    expect(usbKind("Ultra", "SanDisk")).toBe("SanDisk");
  });
});
