import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({ findInstalledStackByAppId: vi.fn() }));
vi.mock("@/lib/server/modules/apps/compose-history", () => ({ readPreviousCompose: vi.fn() }));

import { requireApiSession } from "@/lib/server/modules/auth/api";
import { findInstalledStackByAppId } from "@/lib/server/modules/apps/stacks-repository";
import { readPreviousCompose } from "@/lib/server/modules/apps/compose-history";
import { GET } from "../route";

const request = () => new Request("http://localhost/api/v1/store/apps/demo/compose/previous");
const context = { params: Promise.resolve({ appId: "demo" }) };

beforeEach(() => {
  vi.mocked(findInstalledStackByAppId).mockResolvedValue({ composePath: "/stacks/demo/docker-compose.yml", status: "installed" } as Awaited<ReturnType<typeof findInstalledStackByAppId>>);
});

describe("GET previous Compose", () => {
  it("requires a session before looking up the file", async () => {
    vi.mocked(requireApiSession).mockResolvedValueOnce({ session: null, response: NextResponse.json({}, { status: 401 }) });
    expect((await GET(request(), context)).status).toBe(401);
    expect(findInstalledStackByAppId).not.toHaveBeenCalled();
  });

  it("returns a private download", async () => {
    vi.mocked(readPreviousCompose).mockResolvedValueOnce("services: {}");
    const response = await GET(request(), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(await response.text()).toBe("services: {}");
  });

  it("returns not found without a revision", async () => {
    vi.mocked(readPreviousCompose).mockResolvedValueOnce(null);
    expect((await GET(request(), context)).status).toBe(404);
  });
});
