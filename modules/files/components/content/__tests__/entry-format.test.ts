import { describe, expect, it } from "vitest";
import { formatDeletedAt, formatWasIn } from "@/modules/files/components/content/file-manager-entry-views";

describe("Trash columns", () => {
  it("names the folder an item came from", () => {
    expect(formatWasIn("Media/Films/Interstellar.mkv")).toBe("Media › Films");
    expect(formatWasIn("notes.txt")).toBe("Data");
  });

  it("says today and yesterday in words", () => {
    const now = new Date(2026, 9, 5, 18, 0);
    expect(formatDeletedAt(new Date(2026, 9, 5, 14, 20).toISOString(), now)).toMatch(/^Today, /);
    expect(formatDeletedAt(new Date(2026, 9, 4, 9, 0).toISOString(), now)).toBe("Yesterday");
    expect(formatDeletedAt(new Date(2026, 8, 28).toISOString(), now)).not.toMatch(/2026/);
    expect(formatDeletedAt(new Date(2025, 8, 28).toISOString(), now)).toMatch(/2025/);
  });
});

describe("file sizes", () => {
  it("reads like the canvas", async () => {
    const { formatFileSize } = await import("@/modules/files/components/file-manager-presenters");
    expect(formatFileSize(1)).toBe("1 byte");
    expect(formatFileSize(6)).toBe("6 bytes");
    expect(formatFileSize(2000)).toBe("2 KB");
    expect(formatFileSize(3.1e6)).toBe("3.1 MB");
    expect(formatFileSize(14.2e9)).toBe("14.2 GB");
    expect(formatFileSize(318e9)).toBe("318 GB");
  });

  it("gives a disk the same size in Files, in Settings and on the empty desktop", async () => {
    const { formatStorageValue } = await import("@/modules/files/components/manager/file-manager-derived");
    const { formatSize } = await import("@/modules/settings/components/settings-model");
    const { formatBytesCompact } = await import("@/lib/client/format");
    expect(formatStorageValue(378e9)).toBe("378 GB");
    expect(formatStorageValue(4e12)).toBe("4 TB");
    expect(formatSize(378e9)).toBe("378 GB");
    expect(formatBytesCompact(378e9)).toMatch(/^378(\.0+)? ?GB$/);
  });
});
