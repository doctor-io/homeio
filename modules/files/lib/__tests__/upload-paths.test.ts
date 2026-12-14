import { describe, expect, it } from "vitest";
import { filesFromDrop, uploadPathOf } from "@/modules/files/lib/upload-paths";

type FakeEntry = { isFile: boolean; isDirectory: boolean; fullPath: string; name: string; file?: unknown; createReader?: unknown };

function fileEntry(fullPath: string): FakeEntry {
  const name = fullPath.split("/").pop()!;
  return { isFile: true, isDirectory: false, fullPath, name, file: (ok: (file: File) => void) => ok(new File([fullPath], name)) };
}

/** A folder whose reader answers in batches of one, as a real reader answers in batches of 100. */
function folderEntry(fullPath: string, children: FakeEntry[]): FakeEntry {
  return {
    isFile: false,
    isDirectory: true,
    fullPath,
    name: fullPath.split("/").pop()!,
    createReader: () => {
      const left = [...children];
      return { readEntries: (ok: (batch: FakeEntry[]) => void) => ok(left.splice(0, 1)) };
    },
  };
}

function drop(entries: FakeEntry[]) {
  return {
    items: entries.map((entry) => ({ kind: "file", webkitGetAsEntry: () => entry })),
    files: [],
  } as unknown as DataTransfer;
}

describe("filesFromDrop", () => {
  it("reads dropped folders all the way down and keeps each file's path in the drop", async () => {
    const files = await filesFromDrop(
      drop([
        folderEntry("/photos", [fileEntry("/photos/a.jpg"), folderEntry("/photos/2024", [fileEntry("/photos/2024/b.jpg")])]),
        fileEntry("/notes.txt"),
      ]),
    );

    expect(files.map(uploadPathOf)).toEqual(["photos/a.jpg", "photos/2024/b.jpg", "notes.txt"]);
  });

  it("falls back to the plain file list without entry support", async () => {
    const plain = new File(["x"], "plain.txt");
    const files = await filesFromDrop({ items: [], files: [plain] } as unknown as DataTransfer);
    expect(files).toEqual([plain]);
  });
});
