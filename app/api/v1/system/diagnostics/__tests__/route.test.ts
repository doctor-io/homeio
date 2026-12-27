import { NextRequest, NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { requireApiSession } from "@/lib/server/modules/auth/api";

vi.mock("@/lib/server/modules/system/diagnostics", () => ({ createDiagnosticReport: vi.fn() }));

import { GET } from "@/app/api/v1/system/diagnostics/route";
import { createDiagnosticReport } from "@/lib/server/modules/system/diagnostics";

describe("diagnostic report download", () => {
  const request = new NextRequest("http://localhost/api/v1/system/diagnostics");

  it("requires a session", async () => {
    vi.mocked(requireApiSession).mockResolvedValueOnce({
      session: null,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    expect((await GET(request)).status).toBe(401);
    expect(createDiagnosticReport).not.toHaveBeenCalled();
  });

  it("delivers the JSON file as an attachment with no caching", async () => {
    const report = {
      reportVersion: 1, homeioVersion: "2.1.5", deployment: "host",
      platform: "linux", architecture: "x64", distribution: "ubuntu", distributionVersion: "24.04", availableTools: {},
    };
    vi.mocked(createDiagnosticReport).mockResolvedValue(report);
    const response = await GET(request);
    expect(response.headers.get("Content-Disposition")).toContain("homeio-diagnostics.json");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual(report);
  });
});
