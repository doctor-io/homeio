import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { decideSystemFinish } from "@/lib/server/modules/system/system-finish";

const base = { container: false, scriptExists: true, marker: null, attempt: null, version: "2.0.0-beta.1" };

describe("decideSystemFinish", () => {
  it("runs the system part after an update by an older updater", () => {
    expect(decideSystemFinish({ ...base, marker: null })).toBe("start");
    expect(decideSystemFinish({ ...base, marker: "1.12.0" })).toBe("start");
  });

  it("does nothing once this version's system part is in place", () => {
    expect(decideSystemFinish({ ...base, marker: "2.0.0-beta.1" })).toBe("done");
  });

  it("tries once per version, so a failure does not loop at every restart", () => {
    expect(decideSystemFinish({ ...base, marker: "1.12.0", attempt: "2.0.0-beta.1" })).toBe("failed");
    expect(decideSystemFinish({ ...base, marker: "1.12.0", attempt: "2.0.0-beta.0" })).toBe("start");
  });

  it("never applies in Docker or without the script", () => {
    expect(decideSystemFinish({ ...base, container: true })).toBe("not_needed");
    expect(decideSystemFinish({ ...base, scriptExists: false })).toBe("not_needed");
  });
});
