import { expect, it, vi } from "vitest";

const { scanStorage } = vi.hoisted(() => ({ scanStorage: vi.fn(async () => ({})) }));
// A script install keeps its stacks away from the user's files.
vi.mock("@/lib/server/env", () => ({ serverEnv: { FILES_ROOT: "/DATA", STORE_STACKS_ROOT: "/var/lib/home-server/stacks", STORE_APP_DATA_ROOT: "/DATA/AppData" } }));
vi.mock("@/lib/server/modules/system/storage-analysis-scan", async (original) => ({ ...(await original<object>()), scanStorage }));

it("measures the folder that Files shows", async () => {
  const { storageAnalysisJobs } = await import("@/lib/server/modules/system/storage-analysis");
  storageAnalysisJobs.start("session", []);
  await vi.waitFor(() => expect(scanStorage).toHaveBeenCalled());
  expect(scanStorage).toHaveBeenCalledWith("/DATA", [], expect.anything());
});
