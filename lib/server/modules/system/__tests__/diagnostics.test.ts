import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { isAvailable } from "@/lib/server/platform/process";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";
import { createDiagnosticReport } from "@/lib/server/modules/system/diagnostics";

vi.mock("node:fs/promises", () => ({ readFile: vi.fn() }));
vi.mock("@/lib/server/platform/process", () => ({ isAvailable: vi.fn() }));
vi.mock("@/lib/server/modules/system/update-service", () => ({ isContainerRuntime: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

describe("diagnostic report", () => {
  it("includes only explicitly allowed fields, ignoring identity and secret fields", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_VERSION", "2.1.5");
    vi.stubEnv("DATABASE_URL", "postgres://secret@private-host/secret");
    vi.mocked(isContainerRuntime).mockReturnValue(false);
    vi.mocked(readFile).mockResolvedValue('ID=ubuntu\nVERSION_ID="24.04"\nHOSTNAME=private-host\nSECRET=secret-value\n');
    vi.mocked(isAvailable).mockImplementation(async (tool) => tool !== "pg_dump");
    const report = await createDiagnosticReport();
    expect(report).toEqual({
      reportVersion: 1, homeioVersion: "2.1.5", deployment: "host",
      platform: process.platform, architecture: process.arch,
      distribution: "ubuntu", distributionVersion: "24.04",
      availableTools: { docker: true, pg_dump: false, psql: true, tar: true, systemctl: true, "systemd-run": true },
    });
    expect(JSON.stringify(report)).not.toContain("secret");
    expect(readFile).toHaveBeenCalledExactlyOnceWith("/etc/os-release", "utf8");
  });

  it("omits the container distribution rather than mistaking it for the host", async () => {
    vi.mocked(isContainerRuntime).mockReturnValue(true);
    const report = await createDiagnosticReport();
    expect(report).toMatchObject({ deployment: "docker", distribution: null, distributionVersion: null });
    expect(readFile).not.toHaveBeenCalled();
  });

  it("omits unexpected version and distribution values", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_VERSION", "private-host");
    vi.mocked(isContainerRuntime).mockReturnValue(false);
    vi.mocked(readFile).mockResolvedValue("ID=private-host\nVERSION_ID=secret-value");
    expect(await createDiagnosticReport()).toMatchObject({ homeioVersion: "unknown", distribution: null, distributionVersion: null });
  });
});
