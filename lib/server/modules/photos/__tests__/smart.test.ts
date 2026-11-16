import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => ({ db: {} }));
vi.mock("@/lib/server/modules/photos/library", () => ({}));
vi.mock("@/lib/server/modules/photos/ml", () => ({}));
vi.mock("@/lib/server/modules/system/settings-store", () => ({}));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));

import { cosineDistance } from "@/lib/server/modules/photos/smart";

describe("photo vectors", () => {
  it("measures how alike two faces or photos are", () => {
    expect(cosineDistance([1, 0, 0], [1, 0, 0])).toBeCloseTo(0);
    expect(cosineDistance([1, 0], [0, 1])).toBeCloseTo(1);
    expect(cosineDistance([1, 1], [2, 2])).toBeCloseTo(0);
    expect(cosineDistance([1, 0], [-1, 0])).toBeCloseTo(2);
  });
});
