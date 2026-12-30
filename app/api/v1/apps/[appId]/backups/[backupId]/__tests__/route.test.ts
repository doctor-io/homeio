import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/modules/apps/app-backup", () => ({ openAppBackup: vi.fn() }));
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { openAppBackup } from "@/lib/server/modules/apps/app-backup";
import { GET } from "../route";
const request = new Request("http://localhost/api/v1/apps/demo/backups/app-example");
const context = { params: Promise.resolve({ appId: "demo", backupId: "app-example" }) };
describe("app backup download", () => {
  it("authenticates before opening a file", async () => {
    vi.mocked(requireApiSession).mockResolvedValueOnce({ session: null, response: NextResponse.json({}, { status: 401 }) });
    expect((await GET(request, context)).status).toBe(401);
    expect(openAppBackup).not.toHaveBeenCalled();
  });
  it("streams a private attachment and handles missing files", async () => {
    vi.mocked(openAppBackup).mockResolvedValueOnce({ stream: Readable.from([Buffer.from("test")]), size: 4 } as Awaited<ReturnType<typeof openAppBackup>>);
    const response = await GET(request, context);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(await response.text()).toBe("test");
    vi.mocked(openAppBackup).mockRejectedValueOnce(new Error("missing"));
    expect((await GET(request, context)).status).toBe(404);
  });
});
