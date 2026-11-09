import { run } from "@/lib/server/platform/process";

/** `sshd -t`: the configuration, including Homeio's drop-in, is valid. Throws with sshd's own message. */
export async function validate() {
  await run("sshd", ["-t"], { timeoutMs: 10_000, loggableArgs: ["-t"] });
}

/** Debian names the unit ssh, others sshd; a reload keeps open sessions. */
export async function reload() {
  try {
    await run("systemctl", ["reload", "ssh"], { loggableArgs: ["reload", "ssh"] });
  } catch {
    await run("systemctl", ["reload", "sshd"], { loggableArgs: ["reload", "sshd"] });
  }
}
