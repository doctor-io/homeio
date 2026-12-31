import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("excludes operator environment files from source control and Docker build context", () => {
  for (const filename of [".dockerignore", ".gitignore"]) {
    const rules = readFileSync(filename, "utf8").trim().split(/\r?\n/);
    expect(rules).toContain(".env");
    expect(rules).toContain(".env.*");
    expect(rules.indexOf("!.env.example")).toBeGreaterThan(rules.indexOf(".env.*"));
  }
});
