import { expect, it } from "vitest";
import { run } from "@/lib/server/platform/process";

it("takes a command that ends before reading its input as an ordinary result", async () => {
  // More than a pipe holds, so the write is still going when the command ends.
  const input = "x".repeat(4 * 1024 * 1024);
  await expect(run("which", ["sh"], { input })).resolves.toMatchObject({ exitCode: 0 });
  // Vitest fails the run if the write error went unhandled.
  await new Promise((resolve) => setTimeout(resolve, 50));
});
