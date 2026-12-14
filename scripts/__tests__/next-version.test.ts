import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script, no types
import { nextVersion } from "../next-version.mjs";

describe("next release version", () => {
  it("bumps by the strongest commit type", () => {
    expect(nextVersion("v2.0.0", ["fix: a", "chore: b"])).toBe("2.0.1");
    expect(nextVersion("v2.0.0", ["fix: a", "feat(apps): b"])).toBe("2.1.0");
    expect(nextVersion("v2.0.3", ["feat!: a"])).toBe("3.0.0");
    expect(nextVersion("v2.0.3", ["fix: a\n\nBREAKING CHANGE: b"])).toBe("3.0.0");
  });

  it("has nothing to release for chores, docs and ci alone", () => {
    expect(nextVersion("v2.0.0", ["chore: a", "docs: b", "ci: c", "Merge #96"])).toBeNull();
  });

  it("takes the next free beta number", () => {
    expect(nextVersion("v2.0.0", ["feat: a"], ["v2.0.10-beta.1"], true)).toBe("2.1.0-beta.1");
    expect(nextVersion("v2.0.0", ["feat: a"], ["v2.1.0-beta.1", "v2.1.0-beta.2"], true)).toBe("2.1.0-beta.3");
  });
});
