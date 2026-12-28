import "server-only";
import { createHash } from "node:crypto";

export type PasskeyChallenge = {
  challenge: string; userId: string; origin: string; expiresAt: number;
  securityStamp?: string;
  enrollment?: { userHandle: string; label: string };
};

// A single-process, bounded, one-shot store. Restarting drops unfinished ceremonies.
const challenges = new Map<string, PasskeyChallenge>();
const TTL = 2 * 60_000;
const LIMIT = 256;
function key(kind: "register" | "login", token: string) {
  return kind + ":" + createHash("sha256").update(token).digest("hex");
}
function sweep(now: number) {
  for (const [k, value] of challenges) if (value.expiresAt <= now) challenges.delete(k);
}
export function saveChallenge(kind: "register" | "login", token: string, value: Omit<PasskeyChallenge, "expiresAt">, now = Date.now()) {
  sweep(now);
  const k = key(kind, token);
  if (!challenges.has(k) && challenges.size >= LIMIT) return false;
  challenges.set(k, { ...value, expiresAt: now + TTL });
  return true;
}
export function consumeChallenge(kind: "register" | "login", token: string, userId: string, origin: string, now = Date.now()) {
  sweep(now);
  const k = key(kind, token);
  const value = challenges.get(k);
  challenges.delete(k);
  return value?.userId === userId && value.origin === origin ? value : null;
}
