import "server-only";

import { basename, isAbsolute } from "node:path";
import { run } from "./process";

/** Narrow OpenSSL capability: native HA owns the private file, and the
 * synthetic DNS name is strictly a generated UUID. Never accept raw command
 * arguments or arbitrary certificate subjects from a request. */
export async function createNodeLeafCertificate(keyPath: string, hostname: string): Promise<string> {
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  if (!isAbsolute(keyPath) || !new RegExp(`^\\.identity-${uuid}\\.key$`).test(basename(keyPath)) ||
      !new RegExp(`^node-${uuid}\\.homeio\\.invalid$`).test(hostname)) {
    throw new Error("Invalid HA certificate parameters");
  }
  const result = await run("openssl", [
    "req", "-new", "-x509", "-key", keyPath, "-days", "365",
    "-subj", `/CN=${hostname}`,
    "-addext", `subjectAltName=DNS:${hostname}`,
    "-addext", "basicConstraints=critical,CA:FALSE",
    "-addext", "keyUsage=critical,digitalSignature",
    "-addext", "extendedKeyUsage=serverAuth,clientAuth",
  ], {
    timeoutMs: 10_000, maxBuffer: 8192,
    env: { NODE_ENV: "production", PATH: "/usr/bin:/bin", OPENSSL_CONF: "/dev/null" },
    loggableArgs: [],
  });
  return result.stdout;
}
