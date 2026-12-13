import "server-only";

import { stat } from "node:fs/promises";
import { run } from "@/lib/server/platform/process";

/**
 * ffprobe and ffmpeg, for the videos in Photos. Both are optional: a host
 * without them (the Docker image) keeps videos as they were, dated by the file
 * and without a thumbnail.
 */

export type VideoProbe = {
  streams?: { width?: number; height?: number; tags?: { rotate?: string }; side_data_list?: { rotation?: number }[] }[];
  format?: { tags?: Record<string, string> };
};

/** The first video stream's size and turn, and the container's tags (date, place). */
export async function probeVideo(file: string): Promise<VideoProbe> {
  const { stdout } = await run(
    "ffprobe",
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:stream_tags=rotate:stream_side_data=rotation:format_tags", "-of", "json", file],
    { timeoutMs: 30_000, loggableArgs: ["-v", "error", "-of", "json"] },
  );
  return JSON.parse(stdout) as VideoProbe;
}

/** One frame as a JPEG at `out`: a second in, or the first frame of a shorter clip. */
export async function videoFrame(file: string, out: string) {
  for (const at of ["1", "0"]) {
    await run("ffmpeg", ["-v", "error", "-ss", at, "-i", file, "-frames:v", "1", "-y", out], { timeoutMs: 60_000, loggableArgs: ["-v", "error", "-frames:v", "1"] });
    if (await stat(out).then((s) => s.size > 0, () => false)) return;
  }
  throw new Error("ffmpeg gave no frame");
}

let available: Promise<boolean> | null = null;
/** Whether ffprobe and ffmpeg are both on this host; asked once. */
export function hasVideoTools() {
  available ??= Promise.all([run("ffprobe", ["-version"], { timeoutMs: 10_000 }), run("ffmpeg", ["-version"], { timeoutMs: 10_000 })]).then(
    () => true,
    () => false,
  );
  return available;
}
