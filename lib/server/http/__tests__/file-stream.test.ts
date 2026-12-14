import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fileStream } from "../file-stream";

async function fixture() {
  const file = path.join(await mkdtemp(path.join(tmpdir(), "file-stream-")), "data.bin");
  const bytes = Uint8Array.from({ length: 200_000 }, (_, i) => i % 251);
  await writeFile(file, bytes);
  return { file, bytes };
}

describe("fileStream", () => {
  it("streams the whole file and an inclusive range", async () => {
    const { file, bytes } = await fixture();
    expect(new Uint8Array(await new Response(fileStream(file)).arrayBuffer())).toEqual(bytes);
    const part = new Uint8Array(await new Response(fileStream(file, { start: 70_000, end: 140_000 })).arrayBuffer());
    expect(part).toEqual(bytes.subarray(70_000, 140_001));
  });

  it("survives a client that cancels mid-read", async () => {
    const { file } = await fixture();
    const reader = fileStream(file).getReader();
    await reader.read();
    await expect(reader.cancel()).resolves.toBeUndefined();
  });
});
