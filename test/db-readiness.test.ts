import { describe, expect, it, vi } from "vitest";
import { waitForDatabase } from "../scripts/db-readiness";

function databaseError(code: string) {
  return Object.assign(new Error("database unavailable"), { code });
}

describe("database startup readiness", () => {
  it("waits for the final TCP server before allowing migrations", async () => {
    const probe = vi.fn()
      .mockRejectedValueOnce(databaseError("ECONNREFUSED"))
      .mockRejectedValueOnce(databaseError("57P03"))
      .mockResolvedValueOnce({ rows: [{ "?column?": 1 }] });
    const pause = vi.fn(async () => {});
    await waitForDatabase(probe, { pause });
    expect(probe).toHaveBeenCalledTimes(3);
    expect(pause).toHaveBeenCalledTimes(2);
  });
  it("fails immediately for incorrect credentials and missing databases", async () => {
    for (const code of ["28P01", "3D000", "42501"]) {
      const probe = vi.fn().mockRejectedValue(databaseError(code));
      const pause = vi.fn(async () => {});
      await expect(waitForDatabase(probe, { pause })).rejects.toMatchObject({ code });
      expect(probe).toHaveBeenCalledTimes(1);
      expect(pause).not.toHaveBeenCalled();
    }
  });
  it("gives up on a persistently unreachable database", async () => {
    const probe = vi.fn().mockRejectedValue(databaseError("ECONNREFUSED"));
    const pause = vi.fn(async () => {});
    await expect(waitForDatabase(probe, { attempts: 3, pause })).rejects.toMatchObject({ code: "ECONNREFUSED" });
    expect(probe).toHaveBeenCalledTimes(3);
    expect(pause).toHaveBeenCalledTimes(2);
  });
});
