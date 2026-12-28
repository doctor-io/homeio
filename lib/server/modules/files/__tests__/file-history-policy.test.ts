import { describe, expect, it } from "vitest";
import { DEFAULT_FILE_HISTORY, HISTORY_MAX_FILE_BYTES, historyFolder } from "@/lib/shared/contracts/file-history";
import { decodeVersion, encodeVersion, parseHistorySettings, pruneHistory, type VersionRow } from "@/lib/server/modules/files/file-history-policy";

const enabled = { ...DEFAULT_FILE_HISTORY, enabled: true };
const now = Date.parse("2026-12-28T12:00:00Z");
const row = (id: string, path = "Documents/a.md", age = 0, storedBytes = 600): VersionRow => ({
  id, path, capturedAt: new Date(now - age * 86_400_000), storedBytes, digest: id, sizeBytes: 10,
});
describe("file history policy", () => {
  it("defaults OFF with only a 2 MiB quota", () => {
    expect(parseHistorySettings(undefined)).toEqual(DEFAULT_FILE_HISTORY);
    expect(DEFAULT_FILE_HISTORY.enabled).toBe(false);
  });
  it.each([".env","Documents/.secret.txt","Documents/../x.md","AppData/app/config.yml","Trash/a.md","Network/a.md","Removable/file.md","Documents/script.sh","Documents/clip.mp4","Documents/a\\b.md","Documents//a.md"])("rejects unsupported history path %s", path => expect(historyFolder(path)).toBeNull());
  it("tracks small supported local text extensions", () => {
    expect(historyFolder("Documents/nested/notes.md")).toBe("Documents");
    expect(historyFolder("Download/list.csv")).toBe("Download");
  });
  it("compresses and losslessly round-trips text", () => {
    const bytes = Buffer.from("hello ✓\n".repeat(1000));
    const v = encodeVersion(bytes, "Documents/a.md");
    expect(v.storedBytes).toBeLessThan(bytes.length);
    expect(decodeVersion(v)).toBe(bytes.toString("utf8"));
  });
  it("rejects large, invalid UTF-8 and corrupt versions", () => {
    expect(() => encodeVersion(Buffer.alloc(HISTORY_MAX_FILE_BYTES + 1), "Documents/a.md")).toThrow();
    expect(() => encodeVersion(Buffer.from([0xff]), "Documents/a.md")).toThrow();
    expect(() => decodeVersion({ ...encodeVersion(Buffer.from("safe"), "Documents/a.md"), digest: "wrong" })).toThrow("cannot be read");
  });
  it("prunes deselected, expired and older per-file entries, and clears on disable", () => {
    const rows = [row("new"), row("2"), row("3"), row("4"), row("outside", "Media/x.txt"), row("expired", "Documents/b.md", 8)];
    const p = pruneHistory(rows, enabled, now);
    expect(p.keep.map(x => x.id)).toEqual(["new", "2", "3"]);
    expect(p.remove).toEqual(["4", "outside", "expired"]);
    expect(pruneHistory(rows, DEFAULT_FILE_HISTORY, now).keep).toEqual([]);
  });
  it("enforces the byte budget and rejects unsafe settings", () => {
    const rows = Array.from({length: 10}, (_, i) => row(String(i), "Documents/" + i + ".txt", 0, 500_000));
    const p = pruneHistory(rows, {...enabled, quotaMb: 1}, now);
    expect(p.keep).toHaveLength(2);
    expect(p.usedBytes).toBe(1_000_000);
    expect(() => parseHistorySettings({...enabled, quotaMb: 100})).toThrow();
    expect(() => parseHistorySettings({...enabled, folders: []})).toThrow();
  });
});
