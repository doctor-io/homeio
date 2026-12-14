import { describe, expect, it } from "vitest";
import { contentDisposition } from "@/lib/server/http/content-disposition";

describe("contentDisposition", () => {
  it.each(["文件.txt", "صور 📷.zip", "é'(x)*.txt", 'q"uote\\.txt', "new\nline.txt"])("fits %j in a header", (name) => {
    const value = contentDisposition(name);
    expect(() => new Headers({ "Content-Disposition": value })).not.toThrow();
    const encoded = value.split("filename*=UTF-8''")[1];
    expect(decodeURIComponent(encoded)).toBe(name);
  });

  it("keeps a plain name readable for old clients", () => {
    expect(contentDisposition("report.pdf")).toBe(`attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`);
    expect(contentDisposition("a.mp4", "inline")).toMatch(/^inline; /);
  });
});
