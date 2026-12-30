import "server-only";

const DISTRO_ID = /^[a-z0-9._-]{1,32}$/;
const DISTRO_VERSION = /^[0-9a-z._-]{1,16}$/i;

/** ID and VERSION_ID from os-release text; anything unexpected becomes null. */
export function parseOsRelease(text: string) {
  const fields = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = line.match(/^([A-Z_]+)=(.*)$/);
    if (match?.[1] && match[2] !== undefined) fields.set(match[1], match[2].trim().replace(/^(["'])(.*)\1$/, "$2"));
  }
  const id = fields.get("ID")?.toLowerCase() ?? "";
  const version = fields.get("VERSION_ID") ?? "";
  return {
    distro: DISTRO_ID.test(id) ? id : null,
    distroVersion: DISTRO_ID.test(id) && DISTRO_VERSION.test(version) ? version : null,
  };
}
