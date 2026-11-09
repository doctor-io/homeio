import "server-only";

import type { FixedAddressRequest } from "@/lib/shared/contracts/network";

/** IPv4 dotted quad, each part 0-255, no leading zeros. */
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export class FixedAddressError extends Error {}

const toInt = (ip: string) => ip.split(".").reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;

/** Checks a fixed address before it reaches NetworkManager: a wrong one takes the server off the network. */
export function checkFixedAddress(input: Partial<FixedAddressRequest>): FixedAddressRequest {
  const address = String(input.address ?? "").trim();
  const gateway = String(input.gateway ?? "").trim();
  const prefix = Number(input.prefix ?? 24);
  if (!IPV4.test(address)) throw new FixedAddressError("The address looks like 192.168.1.43");
  if (!IPV4.test(gateway)) throw new FixedAddressError("The router looks like 192.168.1.254");
  if (!Number.isInteger(prefix) || prefix < 8 || prefix > 30) throw new FixedAddressError("The network size must be between /8 and /30");
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  if ((toInt(address) & mask) !== (toInt(gateway) & mask)) throw new FixedAddressError("The router must be on the same network as the address");
  if (address === gateway) throw new FixedAddressError("The address cannot be the router's");
  const host = toInt(address) & ~mask;
  if (host === 0 || host === (~mask >>> 0)) throw new FixedAddressError("That address is reserved on this network");
  const dns = (Array.isArray(input.dns) ? input.dns : []).map((d) => String(d).trim()).filter(Boolean);
  if (dns.some((d) => !IPV4.test(d))) throw new FixedAddressError("Each DNS server looks like 1.1.1.1");
  return { address, prefix, gateway, dns: dns.length ? dns.slice(0, 3) : [gateway] };
}
