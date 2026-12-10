import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/modules/store/catalog", () => ({
  readStoreAsset: vi.fn(),
}));

import { GET } from "@/app/api/v1/store/assets/[sourceId]/[...path]/route";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { readStoreAsset } from "@/lib/server/modules/store/catalog";

function call(path: string[]) {
  return GET(new Request("http://localhost/api/v1/store/assets/homeio"), {
    params: Promise.resolve({ sourceId: "homeio", path }),
  });
}

describe("store asset route", () => {
  beforeEach(() => {
    vi.mocked(readStoreAsset).mockReset();
  });

  it("serves the asset with its type and a locked-down policy", async () => {
    vi.mocked(readStoreAsset).mockResolvedValueOnce({
      bytes: Buffer.from("<svg/>"),
      contentType: "image/svg+xml",
    });

    const response = await call(["Apps", "demo", "icon.svg"]);

    expect(readStoreAsset).toHaveBeenCalledWith("homeio", "Apps/demo/icon.svg");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(await response.text()).toBe("<svg/>");
  });

  it("answers 404 when the store has no such asset", async () => {
    vi.mocked(readStoreAsset).mockResolvedValueOnce(null);

    expect((await call(["Apps", "demo", "nope.svg"])).status).toBe(404);
  });

  it("needs a session", async () => {
    vi.mocked(requireApiSession).mockResolvedValueOnce({
      session: null,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    expect((await call(["Apps", "demo", "icon.svg"])).status).toBe(401);
    expect(readStoreAsset).not.toHaveBeenCalled();
  });
});
