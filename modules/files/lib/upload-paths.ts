/** The name a file is uploaded under: its path inside a picked or dropped folder ("photos/2024/a.jpg"), else its own name. */
export function uploadPathOf(file: File) {
  return file.webkitRelativePath || file.name;
}

/**
 * Every file in a drop, with dropped folders read all the way down. A file
 * found in a folder keeps its path inside the drop, so the folder is rebuilt
 * on the server. Without entry support (old browsers) only plain files come.
 */
export async function filesFromDrop(dataTransfer: DataTransfer): Promise<File[]> {
  // Entries must be taken during the drop event, before the first await.
  const entries = Array.from(dataTransfer.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry));
  if (entries.length === 0) return Array.from(dataTransfer.files);

  const files: File[] = [];
  async function walk(entry: FileSystemEntry): Promise<void> {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      const inFolder = entry.fullPath.replace(/^\//, "");
      // A dropped file has no webkitRelativePath; give it the one a picked folder would have.
      if (inFolder.includes("/")) Object.defineProperty(file, "webkitRelativePath", { value: inFolder });
      files.push(file);
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries answers in batches: read until it returns none.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (batch.length === 0) return;
      for (const child of batch) await walk(child);
    }
  }
  for (const entry of entries) await walk(entry);
  return files;
}
