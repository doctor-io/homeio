import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, stat, readFile, readdir, rm, symlink, chmod } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { DEFAULT_FILE_HISTORY } from "@/lib/shared/contracts/file-history";
import type { ResolvedFilesPath } from "@/lib/server/modules/files/path-resolver";
import { captureBeforeTextWrite, replaceTrackedText, historyEligible } from "@/lib/server/modules/files/file-history-capture";
import { readHistoryPreferences, retainPreviousVersion } from "@/lib/server/modules/files/file-history-repository";
const { pathMock } = vi.hoisted(() => ({ pathMock: vi.fn() }));
vi.mock("@/lib/server/modules/files/path-resolver", () => ({ resolvePathWithinFilesRoot: pathMock }));
vi.mock("@/lib/server/modules/files/file-history-repository", () => ({ readHistoryPreferences: vi.fn(), retainPreviousVersion: vi.fn() }));
let root: string, resolved: ResolvedFilesPath;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(),"homeio-history-"));
  await mkdir(path.join(root,"Documents"));
  const absolutePath = path.join(root,"Documents","a.md"); await writeFile(absolutePath, "old"); await chmod(absolutePath, 0o640);
  resolved = { rootPath:root, relativePath:"Documents/a.md", absolutePath, segments:["Documents","a.md"],exists:true };
  pathMock.mockResolvedValue(resolved);
  vi.mocked(readHistoryPreferences).mockResolvedValue({ settings: {...DEFAULT_FILE_HISTORY, enabled:true}, usedBytes:0, entries:0 });
  vi.mocked(retainPreviousVersion).mockImplementation(async (_u,_p,_b,replace) => { await replace?.(); return true; });
});
afterEach(async () => { await rm(root,{recursive:true,force:true}); });
async function save(content: string, required = false) {
  const info = await stat(resolved.absolutePath);
  return captureBeforeTextWrite({userId:"owner",resolved, info, content, expectedMtimeMs:info.mtimeMs,required});
}
it("does not store anything if disabled", async () => {
  vi.mocked(readHistoryPreferences).mockResolvedValue({settings:DEFAULT_FILE_HISTORY,entries:0,usedBytes:0});
  expect(await save("new")).toBe("not_tracked");
  expect(retainPreviousVersion).not.toHaveBeenCalled();
  expect(await readFile(resolved.absolutePath,"utf8")).toBe("old");
});
it("captures previous bytes before writing; preserves the inode and file mode", async () => {
  const before = await stat(resolved.absolutePath);
  expect(await save("new")).toBe("captured");
  expect((await stat(resolved.absolutePath)).ino).toBe(before.ino);
  expect(vi.mocked(retainPreviousVersion).mock.calls[0]?.[2].toString()).toBe("old");
  expect(await readFile(resolved.absolutePath,"utf8")).toBe("new");
  expect((await stat(resolved.absolutePath)).mode & 0o777).toBe(0o640);
  expect(await readdir(path.dirname(resolved.absolutePath))).toEqual(["a.md"]);
});
it("does not create duplicate history for unchanged text", async () => {
  expect(await save("old")).toBe("unchanged"); expect(retainPreviousVersion).not.toHaveBeenCalled();
});
it("does not alter the original if capture fails or is refused for restoration", async () => {
  vi.mocked(retainPreviousVersion).mockRejectedValueOnce(Error("full"));
  await expect(save("new")).rejects.toThrow("full");
  expect(await readFile(resolved.absolutePath,"utf8")).toBe("old");
  vi.mocked(retainPreviousVersion).mockResolvedValueOnce(false);
  await expect(save("new",true)).rejects.toThrow("disabled");
  expect(await readFile(resolved.absolutePath,"utf8")).toBe("old");
});
it("rejects stale or replaced paths without changing the target", async () => {
  const before = await stat(resolved.absolutePath);
  await writeFile(resolved.absolutePath, "external change");
  await expect(replaceTrackedText(resolved,before,"new")).rejects.toThrow("changed");
  expect(await readFile(resolved.absolutePath,"utf8")).toBe("external change");
  expect(await readdir(path.dirname(resolved.absolutePath))).toEqual(["a.md"]);
});
it("rejects symlink swaps and large files", async () => {
  const before = await stat(resolved.absolutePath);
  const outside = path.join(root,"victim"); await writeFile(outside,"untouched");
  await rm(resolved.absolutePath); await symlink(outside,resolved.absolutePath);
  await expect(replaceTrackedText(resolved,before,"new")).rejects.toThrow("changed");
  expect(await readFile(outside,"utf8")).toBe("untouched");
  await rm(resolved.absolutePath); await writeFile(resolved.absolutePath,Buffer.alloc(128 * 1024 + 1));
  expect(await historyEligible(resolved,await stat(resolved.absolutePath))).toBe(false);
});
