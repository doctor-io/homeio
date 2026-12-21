/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UPLOAD_BATCH_BYTES, uploadFilesToPath } from "@/modules/files/hooks/files-api";

const GB = 1024 ** 3;

function fileOf(name: string, size: number) {
  const file = new File(["x"], name);
  Object.defineProperty(file, "size", { value: size });
  return file;
}

type Sent = { names: string[]; path: FormDataEntryValue | null };
let sent: Sent[] = [];
/** Status answered to each request in turn; 200 once the list runs out. */
let statuses: number[] = [];
let holdFrom = Infinity;

class FakeXhr extends EventTarget {
  upload = new EventTarget();
  status = 0;
  responseText = "";
  open() {}
  abort() {
    this.dispatchEvent(new Event("abort"));
  }
  send(form: FormData) {
    const files = form.getAll("file") as File[];
    sent.push({ names: files.map((file) => file.name), path: form.get("path") });
    if (sent.length >= holdFrom) return;
    this.status = statuses.shift() ?? 200;
    this.responseText =
      this.status === 200
        ? JSON.stringify({ data: { uploaded: files.map((f) => ({ name: f.name, path: f.name, sizeBytes: 1 })), skipped: [] } })
        : JSON.stringify({ error: "No room" });
    queueMicrotask(() => {
      // The body is a little larger than the files: multipart headers.
      this.upload.dispatchEvent(new ProgressEvent("progress", { lengthComputable: true, loaded: 5 * GB, total: 5 * GB }));
      this.dispatchEvent(new Event("load"));
    });
  }
}

describe("uploadFilesToPath", () => {
  beforeEach(() => {
    sent = [];
    statuses = [];
    holdFrom = Infinity;
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends a big selection as several requests and adds the answers up", async () => {
    const files = [fileOf("a", 0.6 * GB), fileOf("b", 0.3 * GB), fileOf("c", 0.6 * GB)];

    const result = await uploadFilesToPath({ destinationPath: "sdc1", files });

    expect(sent).toEqual([
      { names: ["a", "b"], path: "sdc1" },
      { names: ["c"], path: "sdc1" },
    ]);
    expect(result.uploaded.map((file) => file.name)).toEqual(["a", "b", "c"]);
  });

  it("sends a file bigger than a batch on its own", async () => {
    await uploadFilesToPath({ destinationPath: "sdc1", files: [fileOf("a", 1), fileOf("big", 12 * UPLOAD_BATCH_BYTES), fileOf("z", 1)] });

    expect(sent.map((request) => request.names)).toEqual([["a"], ["big"], ["z"]]);
  });

  it("reports progress over the whole selection, not per request", async () => {
    const seen: [number, number][] = [];
    await uploadFilesToPath({
      destinationPath: "sdc1",
      files: [fileOf("a", GB), fileOf("b", GB)],
      onProgress: (loaded, total) => seen.push([loaded, total]),
    });

    expect(seen).toEqual([[GB, 2 * GB], [2 * GB, 2 * GB]]);
  });

  it("stops at the first request that fails and says how much had arrived", async () => {
    statuses = [200, 507];

    await expect(
      uploadFilesToPath({ destinationPath: "sdc1", files: [fileOf("a", GB), fileOf("b", GB), fileOf("c", GB)] }),
    ).rejects.toThrow("No room (1 of 3 files uploaded)");
    expect(sent).toHaveLength(2);
  });

  it("sends nothing more after a cancel", async () => {
    holdFrom = 2;
    const controller = new AbortController();
    const upload = uploadFilesToPath({
      destinationPath: "sdc1",
      files: [fileOf("a", GB), fileOf("b", GB), fileOf("c", GB)],
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    controller.abort();

    await expect(upload).rejects.toMatchObject({ name: "AbortError" });
    expect(sent).toHaveLength(2);
  });
});
