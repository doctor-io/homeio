import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));

import { makeLightVideo, probeVideo } from "@/lib/server/platform/media";

const output = (command: string, args: string[]) => {
  try {
    return execFileSync(command, args, { stdio: ["ignore", "pipe", "ignore"] }).toString();
  } catch {
    return "";
  }
};
const canConvert = output("ffmpeg", ["-hide_banner", "-encoders"]).includes("libx264") && output("ffprobe", ["-version"]) !== "";
const hasZscale = output("ffmpeg", ["-hide_banner", "-filters"]).includes("zscale");

const dir = mkdtempSync(path.join(os.tmpdir(), "light-video-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function convert(name: string, size: string, rate: number, extra: string[] = [], sourceTransfer?: string) {
  const source = path.join(dir, `${name}.mp4`);
  const out = path.join(dir, `${name}.part`);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `testsrc2=s=${size}:r=${rate}:d=0.5`, "-c:v", "libx264", "-preset", "ultrafast", ...extra, "-y", source]);
  const probe = await probeVideo(source);
  if (sourceTransfer) expect(probe.streams?.[0]?.color_transfer).toBe(sourceTransfer);
  await makeLightVideo(source, out, probe);
  return (await probeVideo(out)).streams![0]!;
}

// The hosts without ffmpeg have no copies either.
describe.skipIf(!canConvert)("makeLightVideo", () => {
  it("brings the short side to 720, upright or not, and a fast video to 30 images a second", async () => {
    expect(await convert("wide", "1920x1080", 60)).toMatchObject({ codec_name: "h264", width: 1280, height: 720, avg_frame_rate: "30/1" });
    expect(await convert("tall", "1080x1920", 30)).toMatchObject({ width: 720, height: 1280 });
  });

  it("never enlarges", async () => {
    expect(await convert("small", "640x360", 25)).toMatchObject({ width: 640, height: 360, avg_frame_rate: "25/1" });
  });

  it.skipIf(!hasZscale)("turns HDR into the usual colours", async () => {
    // Set the HLG metadata explicitly: some x264 builds drop the colour tags.
    const hdr = await convert("hdr", "640x360", 30, ["-pix_fmt", "yuv420p10le", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc", "-bsf:v", "h264_metadata=colour_primaries=9:transfer_characteristics=18:matrix_coefficients=9"], "arib-std-b67");
    expect(hdr.color_transfer).toBe("bt709");
  });
});
