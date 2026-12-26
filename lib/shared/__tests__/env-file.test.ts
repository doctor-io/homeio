import { describe, expect, it } from "vitest";
import { formatEnvFile, parseEnvFileContent } from "@/lib/shared/env-file";

describe("parseEnvFileContent", () => {
  it("parses comments, blank lines, and wrapped quotes", () => {
    expect(
      parseEnvFileContent(`
# comment
DATABASE_URL="postgresql://user:pass@localhost:5432/homeio"
PLAIN=value
SINGLE='quoted value'
EMPTY=
INVALID_LINE
      `),
    ).toEqual({
      DATABASE_URL: "postgresql://user:pass@localhost:5432/homeio",
      PLAIN: "value",
      SINGLE: "quoted value",
      EMPTY: "",
    });
  });
});

describe("formatEnvFile", () => {
  it("keeps a password whole, whatever it is made of", () => {
    const env = { A: "p$ss#1 x", B: 'it\'s "q" \\ end\\', C: "two\nlines", D: "plain", E: "" };
    expect(parseEnvFileContent(formatEnvFile(env))).toEqual(env);
    expect(formatEnvFile({ A: "p$ss#1 x", D: "plain", E: "" })).toBe('A="p\\$ss#1 x"\nD=plain\nE=');
  });

  it("leaves a reference to another variable for Docker to follow", () => {
    expect(formatEnvFile({ TZ: "${TZ:-UTC}" })).toBe("TZ=${TZ:-UTC}");
  });
});
