import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseBootHistory, normalizeBootId } from "@/lib/server/modules/system/boot-history-parser";

const f = vi.hoisted(() => ({
  demo: false, container: false, readFile: vi.fn(), uptime: vi.fn(), run: vi.fn(),
}));
vi.mock("@/lib/server/env", () => ({ serverEnv: { get DEMO_MODE() { return f.demo; } } }));
vi.mock("@/lib/server/modules/system/update-service", () => ({ isContainerRuntime: () => f.container }));
vi.mock("node:fs/promises", async (original) => ({ ...(await original<object>()), readFile: f.readFile }));
vi.mock("node:os", async (original) => ({ ...(await original<object>()), uptime: f.uptime }));
vi.mock("@/lib/server/platform/process", () => ({ run: f.run }));

import { getBootHistory } from "@/lib/server/modules/system/boot-history";

const current = "123456789abcdef0123456789abcdef0";
const prior = "abcdef0123456789abcdef0123456789";
const first = Date.parse("2026-12-25T10:00:00Z") * 1000;
const last = first + 60_000_000;
const row = (index = 0, id = current, begin: number | string = first, end: number | string = last) => ({
  index, boot_id: id, first_entry: begin, last_entry: end,
});
const output = JSON.stringify([row(-1, prior), row()]);

describe("journal boot list parsing", () => {
  it("normalizes the kernel ID and uses ID rather than index to identify the current boot", () => {
    expect(normalizeBootId("12345678-9abc-def0-1234-56789abcdef0\n")).toBe(current);
    expect(normalizeBootId("bad")).toBeNull();
    const parsed = parseBootHistory(JSON.stringify([row(-1), row(0, prior)]), current);
    expect(parsed).toEqual({ partial: false, sessions: [
      { status: "previous", firstRecordedAt: "2026-12-25T10:00:00.000Z", lastRecordedAt: "2026-12-25T10:01:00.000Z", observedSeconds: 60 },
      { status: "current", firstRecordedAt: "2026-12-25T10:00:00.000Z", lastRecordedAt: "2026-12-25T10:01:00.000Z", observedSeconds: 60 },
    ] });
  });
  it("understands numeric-string microseconds and legacy UTC text with either delimiter", () => {
    expect(parseBootHistory(JSON.stringify([row(0, current, String(first), String(last))]), current).sessions[0]?.observedSeconds).toBe(60);
    for (const separator of ["—", "  ", " – "]) {
      const parsed = parseBootHistory(`  -1 ${prior} Fri 2026-12-25 10:00:00 UTC${separator}Fri 2026-12-25 10:01:00 UTC\n0 ${current} Fri 2026-12-25 10:00:00 UTC${separator}Fri 2026-12-25 10:01:00 UTC`, current);
      expect(parsed.sessions.map((session) => session.status)).toEqual(["current", "previous"]);
      expect(parsed.partial).toBe(false);
    }
  });
  it("does not infer the current boot if its ID is unknown or absent", () => {
    expect(parseBootHistory(output, null)).toMatchObject({ partial: true, sessions: [{ status: "unknown" }, { status: "unknown" }] });
    expect(parseBootHistory(JSON.stringify([row(0, prior)]), current)).toMatchObject({ partial: true, sessions: [{ status: "previous" }] });
  });
  it("keeps usable records but rejects malformed/duplicate rows and negative observed spans", () => {
    const parsed = parseBootHistory(JSON.stringify([row(), row(), row(-1, prior, last, first), row(-2, "secret"), row(-3, prior, 0)]), current);
    expect(parsed.partial).toBe(true);
    expect(parsed.sessions).toHaveLength(2);
    expect(parsed.sessions[1]?.observedSeconds).toBeNull();
    expect(JSON.stringify(parsed)).not.toContain(current);
    expect(JSON.stringify(parsed)).not.toContain("secret");
  });
  it("handles empty, invalid, and unrecognized journal output", () => {
    for (const empty of ["", "[]"]) expect(parseBootHistory(empty, current)).toEqual({ sessions: [], partial: false });
    for (const invalid of ["invalid", "{", "{}", "0 bad Fri 2026-12-25 10:00:00 UTC", `0 ${current} Fri 2026-02-30 10:00:00 UTC—Fri 2026-12-25 10:01:00 UTC`]) {
      expect(parseBootHistory(invalid, current)).toEqual({ sessions: [], partial: true });
    }
  });
  it("bounds returned sessions and sorts by boot index, not wall clock", () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(-i, i === 0 ? current : i.toString(16).padStart(32, "0"), first + i * 1000, last));
    const parsed = parseBootHistory(JSON.stringify(rows.reverse()), current);
    expect(parsed.sessions).toHaveLength(30);
    expect(parsed.sessions[0]?.status).toBe("current");
    expect(parsed.sessions[29]?.firstRecordedAt).toBe(new Date(first / 1000 + 29).toISOString());
    expect(parsed.partial).toBe(false);
  });
});

describe("boot history service", () => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  afterEach(() => Object.defineProperty(process, "platform", platformDescriptor));
  beforeEach(() => {
    f.demo = false;
    f.container = false;
    f.uptime.mockReturnValue(3600);
    f.readFile.mockResolvedValue(current);
    f.run.mockResolvedValue({ stdout: output, stderr: "" });
    Object.defineProperty(process, "platform", { ...platformDescriptor, value: "linux" });
  });

  it("uses bounded, fixed, read-only arguments and does not serialize identifiers", async () => {
    const result = await getBootHistory();
    expect(result).toMatchObject({ status: "available", reason: null, uptimeSeconds: 3600 });
    expect(Date.parse(result.checkedAt) - Date.parse(result.estimatedBootAt!)).toBe(3_600_000);
    expect(f.run).toHaveBeenCalledWith("journalctl", ["--list-boots", "--system", "--no-pager", "--no-legend", "--utc", "--output=json", "--lines=30"], expect.objectContaining({ timeoutMs: 8000, maxBuffer: 524288, env: expect.objectContaining({ LC_ALL: "C", TZ: "UTC" }) }));
    expect(JSON.stringify(result)).not.toContain(current);
  });
  it.each(["demo", "container", "unsupported"] as const)("does not inspect host data in %s mode", async (mode) => {
    f.demo = mode === "demo";
    f.container = mode === "container";
    if (mode === "unsupported") Object.defineProperty(process, "platform", { ...platformDescriptor, value: "darwin" });
    expect(await getBootHistory()).toMatchObject({ status: "unavailable", reason: mode, uptimeSeconds: null, sessions: [] });
    expect(f.run).not.toHaveBeenCalled();
    expect(f.readFile).not.toHaveBeenCalled();
    expect(f.uptime).not.toHaveBeenCalled();
  });
  it("preserves host uptime but distinguishes an unreadable journal from no records", async () => {
    f.run.mockRejectedValueOnce(new Error("private log path"));
    const failed = await getBootHistory();
    expect(failed).toMatchObject({ reason: "journal_unavailable", uptimeSeconds: 3600, sessions: [] });
    expect(JSON.stringify(failed)).not.toContain("private");
    f.run.mockResolvedValueOnce({ stdout: "[]", stderr: "" });
    expect(await getBootHistory()).toMatchObject({ reason: "no_records" });
  });
  it("flags restricted journal access, invalid identity, or malformed output", async () => {
    f.run.mockResolvedValueOnce({ stdout: output, stderr: "permission warning" });
    expect(await getBootHistory()).toMatchObject({ status: "partial", reason: "partial_records" });
    f.readFile.mockRejectedValueOnce(new Error("not readable"));
    expect(await getBootHistory()).toMatchObject({ status: "partial", sessions: [{ status: "unknown" }, { status: "unknown" }] });
    f.run.mockResolvedValueOnce({ stdout: "malformed", stderr: "" });
    expect(await getBootHistory()).toMatchObject({ status: "unavailable", reason: "journal_unavailable" });
  });
  it("shares concurrent reads and releases the in-flight request after completion", async () => {
    await Promise.all([getBootHistory(), getBootHistory(), getBootHistory()]);
    expect(f.run).toHaveBeenCalledTimes(1);
    await getBootHistory();
    expect(f.run).toHaveBeenCalledTimes(2);
  });
});
