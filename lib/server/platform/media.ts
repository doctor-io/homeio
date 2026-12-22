import "server-only";

import { stat } from "node:fs/promises";
import { run } from "@/lib/server/platform/process";

/**
 * ffprobe and ffmpeg, for the videos in Photos. Both are optional: a host
 * without them (the Docker image) keeps videos as they were, dated by the file
 * and without a thumbnail.
 */

export type VideoProbe = {
  streams?: { width?: number; height?: number; codec_name?: string; avg_frame_rate?: string; color_transfer?: string; tags?: { rotate?: string }; side_data_list?: { rotation?: number }[] }[];
  format?: { bit_rate?: string; tags?: Record<string, string> };
};

/** The first video stream's size, turn and format, and the container's rate and tags (date, place). */
export async function probeVideo(file: string): Promise<VideoProbe> {
  const { stdout } = await run(
    "ffprobe",
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name,avg_frame_rate,color_transfer:stream_tags=rotate:stream_side_data=rotation:format=bit_rate:format_tags", "-of", "json", file],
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

const HDR = new Set(["arib-std-b67", "smpte2084"]);

/** A 720p H.264 copy at `out`, at most 2 Mbit/s, on one core and behind everything else. */
export async function makeLightVideo(file: string, out: string, probe: VideoProbe) {
  const stream = probe.streams?.[0];
  const [frames, seconds] = (stream?.avg_frame_rate ?? "").split("/").map(Number);
  const filters = [
    // The short side to 720, never enlarged, both sides even as H.264 needs.
    "scale='if(gt(iw,ih),-2,trunc(min(720,iw)/2)*2)':'if(gt(iw,ih),trunc(min(720,ih)/2)*2,-2)'",
    ...(frames / seconds > 31 ? ["fps=30"] : []),
    // An iPhone films in HDR: without this the copy comes out grey.
    ...(HDR.has(stream?.color_transfer ?? "") ? ["zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv"] : []),
    "format=yuv420p",
  ];
  await run(
    "ffmpeg",
    [
      ...["-nostdin", "-v", "error", "-threads", "1", "-i", file],
      ...["-map", "0:v:0", "-map", "0:a:0?", "-filter_threads", "1", "-vf", filters.join(",")],
      ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-maxrate", "2000k", "-bufsize", "4000k", "-g", "60", "-threads", "1"],
      ...["-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", "-f", "mp4", "-y", out],
    ],
    // ponytail: a film too long for three hours of work keeps only its original.
    { timeoutMs: 3 * 60 * 60_000, lowPriority: true, loggableArgs: ["-v", "error", "-c:v", "libx264"] },
  );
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
