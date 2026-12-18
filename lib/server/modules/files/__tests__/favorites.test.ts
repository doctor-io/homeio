import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => ({ db: {} }));
vi.mock("@/lib/server/modules/files/path-resolver", () => ({ resolvePathWithinFilesRoot: vi.fn() }));

const { movedPaths, withoutDeleted } = await import("@/lib/server/modules/files/favorites");

describe("movedPaths", () => {
  it("follows a renamed favorite and the favorites inside it, and nothing else", () => {
    expect(movedPaths(["Family", "Family/2024", "Family photos", "Media"], "Family", "Home")).toEqual([
      "Home",
      "Home/2024",
      "Family photos",
      "Media",
    ]);
  });
});

describe("withoutDeleted", () => {
  it("drops a folder deleted for good and the favorites inside it", () => {
    expect(withoutDeleted(["Family", "Family/2024", "Family photos", "Media"], ["Family"])).toEqual([
      "Family photos",
      "Media",
    ]);
  });
});
