import { describe, expect, it } from "vitest";
import { levelOf } from "@/modules/apps/components/app-window/app-logs-tab";

describe("log levels", () => {
  it("reads the level a line names first", () => {
    expect(levelOf({ stream: "stdout", message: "[2026-10-07 14:32:15][ERROR] SMTP error: connection refused" })).toBe("error");
    expect(levelOf({ stream: "stdout", message: "WARN Slow query took 1.8 s" })).toBe("warn");
    expect(levelOf({ stream: "stdout", message: "level=debug msg=\"GET /api/sync 200\"" })).toBe("debug");
    expect(levelOf({ stream: "stderr", message: "INFO an error page was served" })).toBe("info");
    expect(levelOf({ stream: "stdout", message: "Rocket has launched" })).toBe("info");
  });
});
