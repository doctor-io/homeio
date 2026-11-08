import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/modules/files/google-drive", () => ({
  getAccessToken: async () => "token",
  GoogleDriveError: class extends Error {
    constructor(message: string, readonly code: string, readonly statusCode = 500) {
      super(message);
    }
  },
}));
vi.mock("@/lib/server/modules/files/path-resolver", () => ({ resolvePathWithinFilesRoot: vi.fn() }));
vi.mock("@/lib/server/modules/notifications/service", () => ({ createNotification: vi.fn() }));

import { getDriveAbout, listDriveFiles } from "@/lib/server/modules/files/google-drive-api";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

afterEach(() => fetchMock.mockReset());

describe("Google Drive API", () => {
  it("lists what others shared, named as the board names it", async () => {
    fetchMock.mockResolvedValue(json({ files: [{ id: "a", name: "Invoices", mimeType: "application/vnd.google-apps.folder" }] }));
    const result = await listDriveFiles("c1", "shared");
    const query = new URL(fetchMock.mock.calls[0]![0] as string).searchParams.get("q");
    expect(query).toBe("sharedWithMe = true and trashed = false");
    expect(result.folderName).toBe("Shared with me");
    expect(result.entries[0]).toMatchObject({ name: "Invoices", isFolder: true });
    // One call: no metadata lookup for a list that is not a folder.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses an id that would change the query", async () => {
    await expect(listDriveFiles("c1", "x' or name contains '")).rejects.toThrow("Not a Drive item");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads the quota, with no limit for pooled storage", async () => {
    fetchMock.mockResolvedValueOnce(json({ user: { displayName: "Ahmed" }, storageQuota: { limit: "16106127360", usage: "6657199308" } }));
    expect(await getDriveAbout("c1")).toEqual({ name: "Ahmed", usedBytes: 6657199308, limitBytes: 16106127360 });
    fetchMock.mockResolvedValueOnce(json({ storageQuota: { usage: "10" } }));
    expect(await getDriveAbout("c1")).toEqual({ name: null, usedBytes: 10, limitBytes: null });
  });
});
