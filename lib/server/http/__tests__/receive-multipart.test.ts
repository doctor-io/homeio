import busboy from "busboy";
import { describe, expect, it, vi } from "vitest";
import { receiveMultipart } from "@/lib/server/http/receive-multipart";

const HEAD = '--XX\r\nContent-Disposition: form-data; name="files"; filename="a.txt"\r\n\r\n';
const parser = () => busboy({ headers: { "content-type": "multipart/form-data; boundary=XX" } });

function body(chunks: string[], end?: Error) {
  const left = [...chunks];
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      // Late, as a lost connection is: the file has started by then.
      if (!left.length && end) await new Promise((resolve) => setTimeout(resolve, 20));
      const next = left.shift();
      if (next !== undefined) controller.enqueue(new TextEncoder().encode(next));
      else if (end) controller.error(end);
      else controller.close();
    },
  });
}

async function read(stream: AsyncIterable<Buffer>) {
  let text = "";
  for await (const chunk of stream) text += chunk.toString();
  return text;
}

describe("receiveMultipart", () => {
  it("answers with what each file gave", async () => {
    await expect(receiveMultipart({ body: body([HEAD, "hello", "\r\n--XX--\r\n"]), parser: parser(), onFile: read })).resolves.toEqual(["hello"]);
  });

  it("rejects when the client goes away, instead of an uncaught exception that stops the server", async () => {
    const uncaught = vi.fn();
    const before = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    process.on("uncaughtException", uncaught);
    try {
      const file = vi.fn(read);
      await expect(receiveMultipart({ body: body([HEAD, "hel"], new Error("aborted")), parser: parser(), onFile: file })).rejects.toThrow("aborted");
      // The file being written was ended too, so its half can be removed.
      await expect(file.mock.results[0]!.value).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(uncaught).not.toHaveBeenCalled();
    } finally {
      process.removeAllListeners("uncaughtException");
      for (const listener of before) process.on("uncaughtException", listener);
    }
  });

  it("rejects with the file's own error at once", async () => {
    const full = new Error("disk full");
    await expect(
      receiveMultipart({ body: body([HEAD, ...Array<string>(200).fill("x".repeat(65_536))]), parser: parser(), onFile: async () => Promise.reject(full) }),
    ).rejects.toBe(full);
  });
});
