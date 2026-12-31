import "server-only";

import { spawn } from "node:child_process";
import { accessSync, constants as fsConstants } from "node:fs";
import { constants, setPriority } from "node:os";
import path from "node:path";
import { ClusterStateError } from "@/lib/server/modules/ha/state";

export type InventoryRoot = { path: string; filesystemId: string; inode: string; mountId: string };
export type InventoryLimits = { entries: number; spoolBytes: number; bytesPerSecond: number; children: number; reserveBytes: number };

/** Narrow native-installer Python3 capability. Fixed trusted packaged script,
 * no shell, arbitrary program, user script, environment or output capture.
 * Cancellation waits for the actual child to close, never releases a work
 * guard while uninterruptible filesystem I/O may still be active. */
export async function runHaInventory(source: InventoryRoot, output: InventoryRoot, limits: InventoryLimits, signal: AbortSignal) {
  signal.throwIfAborted();
  const script = path.resolve(process.cwd(), "scripts/ha-file-inventory.py");
  try {
    accessSync(script, fsConstants.R_OK);
  } catch {
    // The Docker image must ship this helper (Dockerfile copies it
    // explicitly; Next standalone tracing does not carry scripts/).
    // Name it plainly instead of a generic inventory failure.
    throw new ClusterStateError("conflict", "inventory-helper-missing",
      "scripts/ha-file-inventory.py is missing from this Homeio install");
  }
  const args = ["-I", script,
    source.path, output.path, source.filesystemId, source.inode, source.mountId,
    output.filesystemId, output.inode, output.mountId,
    ...[limits.entries, limits.spoolBytes, limits.bytesPerSecond, limits.children, limits.reserveBytes].map(String)];
  await new Promise<void>((resolve, reject) => {
    const child = spawn("/usr/bin/python3", args, { stdio: "ignore", env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", NODE_ENV: "production" } });
    let stopped = false;
    let failed = false;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      try { child.kill("SIGTERM"); } catch { /* Await close regardless. */ }
      escalation = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* Already closed. */ } }, 5000);
      escalation.unref();
    };
    const deadline = setTimeout(stop, 12 * 60 * 60_000);
    deadline.unref();
    child.once("spawn", () => {
      if (child.pid) {
        try { setPriority(child.pid, constants.priority.PRIORITY_LOW); } catch { /* Best effort. */ }
      }
      if (stopped) { try { child.kill("SIGTERM"); } catch { /* Await close. */ } }
    });
    child.once("error", () => { failed = true; });
    child.once("close", code => {
      clearTimeout(deadline);
      clearTimeout(escalation);
      signal.removeEventListener("abort", stop);
      if (code === 0 && !stopped && !failed && !signal.aborted) resolve();
      else reject(new ClusterStateError("conflict", "inventory-blocked",
        "a file or folder being copied changed while it was checked, or has a type Homeio cannot copy safely (link, special file or extra permissions)"));
    });
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
  signal.throwIfAborted();
}
