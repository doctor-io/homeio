/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UPLOAD_PIECE_BYTES, uploadFilesToPath } from "@/modules/files/hooks/files-api";

const MB = 1024 ** 2;
const small = (count: number, prefix = "s") => Array.from({ length: count }, (_, i) => fileOf(`${prefix}${i}`, 3 * MB));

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
      this.upload.dispatchEvent(new ProgressEvent("progress", { lengthComputable: true, loaded: 5000 * MB, total: 5000 * MB }));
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

  it("sends a big selection of small files as several requests and adds the answers up", async () => {
    // 341 files of 3 MB fill one request of 1 GB.
    const result = await uploadFilesToPath({ destinationPath: "sdc1", files: small(400) });

    expect(sent.map((request) => [request.names.length, request.path])).toEqual([[341, "sdc1"], [59, "sdc1"]]);
    expect(result.uploaded).toHaveLength(400);
  });

  it("reports progress over the whole selection, not per request", async () => {
    const seen: [number, number][] = [];
    await uploadFilesToPath({
      destinationPath: "sdc1",
      files: small(400),
      onProgress: (loaded, total) => seen.push([loaded, total]),
    });

    expect(seen).toEqual([[1023 * MB, 1200 * MB], [1200 * MB, 1200 * MB]]);
  });

  it("stops at the first request that fails and says how much had arrived", async () => {
    statuses = [200, 507];

    await expect(uploadFilesToPath({ destinationPath: "sdc1", files: small(800) })).rejects.toThrow("No room (341 of 800 files uploaded)");
    expect(sent).toHaveLength(2);
  });

  it("sends nothing more after a cancel", async () => {
    holdFrom = 2;
    const controller = new AbortController();
    const upload = uploadFilesToPath({
      destinationPath: "sdc1",
      files: small(800),
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    controller.abort();

    await expect(upload).rejects.toMatchObject({ name: "AbortError" });
    expect(sent).toHaveLength(2);
  });
});

/** A server that keeps what arrives, and a connection that can be cut under it. */
class PieceServer {
  received = 0;
  log: string[] = [];
  /** What happens to each request in turn: "ok" once the list runs out. */
  fate: ("ok" | "cut" | "answer lost" | number)[] = [];
  finished = false;
  constructor(readonly size: number) {}

  xhr() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const server = this;
    return class extends EventTarget {
      upload = new EventTarget();
      status = 0;
      responseText = "";
      method = "";
      offset = 0;
      open(method: string, url: string) {
        this.method = method;
        this.offset = Number(new URL(url, "http://x").searchParams.get("offset"));
      }
      abort() {
        this.dispatchEvent(new Event("abort"));
      }
      send(body?: Blob) {
        server.log.push(this.method === "GET" ? "ask" : `${this.offset / MB}+${body!.size / MB}`);
        const fate = server.fate.shift() ?? "ok";
        queueMicrotask(() => {
          if (typeof fate === "number") {
            this.status = fate;
            this.responseText = '{"error":"No room"}';
            return this.dispatchEvent(new Event("load"));
          }
          if (this.method === "POST") {
            // Half of a cut piece got through.
            server.received = this.offset + (fate === "cut" ? body!.size / 2 : body!.size);
            this.upload.dispatchEvent(new ProgressEvent("progress", { loaded: body!.size }));
          }
          if (fate !== "ok") {
            server.finished ||= server.received === server.size;
            return this.dispatchEvent(new Event("error"));
          }
          const already = server.finished;
          server.finished ||= server.received === server.size;
          this.status = 200;
          this.responseText = JSON.stringify({
            data: { received: server.received, ...(server.finished && { result: already ? "skipped" : "uploaded" }) },
          });
          this.dispatchEvent(new Event("load"));
        });
      }
    };
  }
}

describe("a big file", () => {
  const big = () => new File([new Uint8Array(20 * MB)], "film.mkv", { lastModified: 1 });
  let server: PieceServer;
  beforeEach(() => {
    vi.useFakeTimers();
    server = new PieceServer(20 * MB);
    vi.stubGlobal("XMLHttpRequest", server.xhr());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const run = async (options: Partial<Parameters<typeof uploadFilesToPath>[0]> = {}) => {
    const upload = uploadFilesToPath({ destinationPath: "sdc1", files: [big()], ...options });
    upload.catch(() => {});
    await vi.runAllTimersAsync();
    return upload;
  };

  it("goes in pieces", async () => {
    expect(UPLOAD_PIECE_BYTES).toBe(8 * MB);
    const result = await run();
    expect(server.log).toEqual(["ask", "0+8", "8+8", "16+4"]);
    expect(result.uploaded).toEqual([{ name: "film.mkv", path: "film.mkv", sizeBytes: 20 * MB }]);
  });

  it("goes on from the last byte that arrived after a cut, and says it is waiting", async () => {
    server.fate = ["ok", "ok", "cut", "cut", 502];
    const waiting: boolean[] = [];
    const result = await run({ onProgress: (_loaded, _total, wait) => waiting.push(Boolean(wait)) });
    expect(server.log).toEqual(["ask", "0+8", "8+8", "ask", "ask", "ask", "12+8"]);
    expect(result.uploaded).toHaveLength(1);
    expect(waiting).toContain(true);
    expect(waiting.at(-1)).toBe(false);
  });

  it("goes on from what an earlier try left", async () => {
    server.received = 10 * MB;
    await run();
    expect(server.log).toEqual(["ask", "10+8", "18+2"]);
  });

  it("counts as uploaded when only the last answer got lost", async () => {
    server.fate = ["ok", "ok", "ok", "answer lost"];
    const result = await run();
    expect(result).toMatchObject({ uploaded: [{ name: "film.mkv" }], skipped: [] });
  });

  it("is skipped when the server already has it", async () => {
    server.finished = true;
    expect(await run()).toEqual({ uploaded: [], skipped: ["film.mkv"] });
  });

  it("does not try again when Homeio refuses", async () => {
    server.fate = ["ok", 507];
    await expect(run()).rejects.toThrow("No room");
    expect(server.log).toHaveLength(2);
  });

  it("gives up in the end, and says the same file can go on later", async () => {
    server.fate = Array(500).fill(503);
    await expect(run()).rejects.toThrow("Upload the same file again to go on");
    expect(server.log).toHaveLength(61);
  });

  it("asks the server to drop what arrived after a cancel", async () => {
    const drop = vi.fn(async () => new Response());
    vi.stubGlobal("fetch", drop);
    const controller = new AbortController();
    server.fate = ["ok", "ok", 503];
    const upload = run({ signal: controller.signal, onProgress: (_l, _t, wait) => wait && controller.abort() });
    await expect(upload).rejects.toMatchObject({ name: "AbortError" });
    expect(drop).toHaveBeenCalledWith(expect.stringContaining("name=film.mkv"), { method: "DELETE" });
  });
});
