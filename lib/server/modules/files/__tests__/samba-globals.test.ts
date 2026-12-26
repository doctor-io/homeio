import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { withHomeioSambaGlobals } from "@/lib/server/modules/files/local-sharing";

// The shape of Debian 12's /etc/samba/smb.conf, cut down.
const DEBIAN = `#======================= Global Settings =======================

[global]

## Browsing/Identification ###
   workgroup = WORKGROUP
#   map to guest = bad user (a comment, left alone)
   server role = standalone server
   map to guest = bad user

[homes]
   comment = Home Directories
`;

const valuesOf = (conf: string, name: string) =>
  conf.split("\n").filter((line) => new RegExp(`^\\s*${name}\\s*=`, "i").test(line)).map((line) => line.split("=")[1].trim());

describe("withHomeioSambaGlobals", () => {
  it("refuses unknown users instead of mapping them to guest, keeping a single value", () => {
    const next = withHomeioSambaGlobals(DEBIAN);
    expect(valuesOf(next, "map to guest")).toEqual(["Never"]);
    expect(next).toContain("#   map to guest = bad user (a comment, left alone)");
    expect(valuesOf(next, "create mask")).toEqual(["0775"]);
    expect(next.indexOf("map to guest = Never")).toBeLessThan(next.indexOf("[homes]"));
  });

  it("adds the guest setting to a server that already has the masks, and is then stable", () => {
    const withMasksOnly = DEBIAN.replace(
      "[global]\n",
      "[global]\n   # Homeio: what one share login creates, the others can change\n   create mask = 0775\n   directory mask = 0775\n",
    );
    const next = withHomeioSambaGlobals(withMasksOnly);
    expect(valuesOf(next, "map to guest")).toEqual(["Never"]);
    expect(valuesOf(next, "create mask")).toEqual(["0775"]);
    expect(withHomeioSambaGlobals(next)).toBe(next);
  });

  it("turns user shares on, since Homeio shares through them and some Samba builds ship them off", () => {
    const off = DEBIAN.replace("   server role", "   usershare max shares = 0\n   server role");
    const next = withHomeioSambaGlobals(off);
    expect(valuesOf(next, "usershare max shares")).toEqual(["100"]);
    expect(valuesOf(next, "usershare path")).toEqual(["/var/lib/samba/usershares"]);
    expect(next.indexOf("usershare path")).toBeLessThan(next.indexOf("[homes]"));
    expect(withHomeioSambaGlobals(next)).toBe(next);
  });

  it("allows guest user shares on a server that came from CasaOS, whose smb.conf leaves them out", () => {
    // Cut down from what CasaOS writes over Debian's file.
    const casaos = "[global]\n   min protocol = SMB2\n   map to guest = bad user\n   include=/etc/samba/smb.casa.conf\n";
    const next = withHomeioSambaGlobals(casaos);
    expect(valuesOf(next, "usershare allow guests")).toEqual(["yes"]);
    expect(next).toContain("include=/etc/samba/smb.casa.conf");
    expect(withHomeioSambaGlobals(next)).toBe(next);
  });

  it("allows guest user shares on a server 2.2.0-beta.2 already set up, keeping a single value", () => {
    const beta = withHomeioSambaGlobals(DEBIAN)
      .replace(/^.*Homeio: shared folders can be read without a login.*\n.*usershare allow guests.*\n/m, "")
      .replace("   server role", "   usershare allow guests = no\n   server role");
    const next = withHomeioSambaGlobals(beta);
    expect(valuesOf(next, "usershare allow guests")).toEqual(["yes"]);
    expect(valuesOf(next, "usershare max shares")).toEqual(["100"]);
    expect(withHomeioSambaGlobals(next)).toBe(next);
  });

  it("leaves a file without a [global] section alone", () => {
    expect(withHomeioSambaGlobals("[homes]\n   map to guest = bad user\n")).toBe("[homes]\n   map to guest = bad user\n");
  });
});
