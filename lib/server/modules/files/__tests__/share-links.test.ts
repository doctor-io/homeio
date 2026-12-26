import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/db/drizzle", () => ({ db: {} }));
vi.mock("@/lib/server/env", () => ({ serverEnv: { AUTH_SESSION_SECRET: "x".repeat(40) } }));

import {
  isShareLinkExpired,
  isShareLinkUnlocked,
  shareUnlockValue,
  sharedFileKind,
} from "@/lib/server/modules/files/share-links";

const row = {
  token: "abcdefghijklmnopqrstuv",
  path: "Pictures/dunes.jpg",
  expiresAt: null,
  passwordHash: "salt:hash",
  allowDownload: true,
  createdAt: new Date(),
};

describe("share links", () => {
  it("plays pictures, video and sound on the page and hands everything else over as a file", () => {
    expect(sharedFileKind("dunes.JPG")).toEqual({ mime: "image/jpeg", inline: "image" });
    expect(sharedFileKind("trip.mp4").inline).toBe("video");
    expect(sharedFileKind("drawing.svg")).toEqual({ mime: "application/octet-stream", inline: null });
    // Most browsers cannot show it.
    expect(sharedFileKind("photo.HEIC").inline).toBeNull();
    expect(sharedFileKind("page.html").inline).toBeNull();
    expect(sharedFileKind("report.pdf").inline).toBeNull();
  });

  it("stops working once expired", () => {
    expect(isShareLinkExpired({ expiresAt: null })).toBe(false);
    expect(isShareLinkExpired({ expiresAt: new Date(Date.now() - 1) })).toBe(true);
  });

  it("opens a protected link only with the cookie for its current password", () => {
    const cookie = shareUnlockValue(row);
    expect(isShareLinkUnlocked(row, undefined)).toBe(false);
    expect(isShareLinkUnlocked(row, cookie)).toBe(true);
    expect(isShareLinkUnlocked({ ...row, passwordHash: "salt:other" }, cookie)).toBe(false);
    expect(isShareLinkUnlocked({ ...row, token: "zzzzzzzzzzzzzzzzzzzzzz" }, cookie)).toBe(false);
    expect(isShareLinkUnlocked({ ...row, passwordHash: null }, undefined)).toBe(true);
  });
});
