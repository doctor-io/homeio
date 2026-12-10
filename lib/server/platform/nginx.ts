import { run } from "@/lib/server/platform/process";

/** `nginx -t` then a graceful reload: open connections finish on the old config. */
export async function testAndReload() {
  await run("nginx", ["-t"], { timeoutMs: 15_000, loggableArgs: ["-t"] });
  await run("nginx", ["-s", "reload"], { timeoutMs: 15_000, loggableArgs: ["-s", "reload"] });
}
