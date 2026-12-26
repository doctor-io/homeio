"use client";

import { Film, Maximize2, Pause, Play } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { formatFileSize } from "@/modules/files/components/file-manager-presenters";
import { VIDEO_EXTS } from "@/lib/shared/media-types";
import { siblingsOfKind, type FileViewerProps } from "@/modules/files/components/viewers/file-viewer";
import { formatTime, Scrubber } from "@/modules/files/components/viewers/media-controls";
import { useEffect, useRef, useState } from "react";

// "Video player" from the canvas: the video edge to edge, controls on a dark
// glass bar over it, and the folder's other videos on the side.

const SPEEDS = [1, 1.25, 1.5, 2, 0.5];

function SkipIcon({ forward }: { forward: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={forward ? "M13 7l5 5-5 5M6 7l5 5-5 5" : "M11 7L6 12l5 5M18 7l-5 5 5 5"} />
    </svg>
  );
}

export function VideoPlayer({ entry, assetUrl, siblings, folderLabel, onOpen }: FileViewerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [failed, setFailed] = useState(false);
  const videos = siblingsOfKind(siblings, VIDEO_EXTS);

  // Remounted for each video (keyed by path), so state starts fresh.
  useEffect(() => {
    stageRef.current?.focus({ preventScroll: true });
  }, []);

  function toggle() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  }

  function skip(seconds: number) {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = Math.min(Math.max(video.currentTime + seconds, 0), video.duration || 0);
  }

  return (
    <div className="flex min-h-0 flex-1 gap-3.5">
      <div
        ref={stageRef}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === " " || event.key === "k") {
            event.preventDefault();
            toggle();
          } else if (event.key === "ArrowLeft") skip(-10);
          else if (event.key === "ArrowRight") skip(10);
        }}
        className="relative flex min-w-0 flex-1 items-center justify-center overflow-hidden rounded-[22px] bg-black outline-none"
      >
        <video
          ref={videoRef}
          src={assetUrl(entry.path)}
          autoPlay
          playsInline
          onClick={toggle}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onLoadedMetadata={(event) => {
            setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0);
            event.currentTarget.playbackRate = speed;
          }}
          onProgress={(event) => {
            const ranges = event.currentTarget.buffered;
            if (ranges.length > 0) setBuffered(ranges.end(ranges.length - 1));
          }}
          onError={() => setFailed(true)}
          onEnded={() => {
            const index = videos.findIndex((video) => video.path === entry.path);
            const next = videos[index + 1];
            if (next) onOpen(next);
          }}
          className="size-full object-contain"
        />

        <div className="pointer-events-none absolute top-5 left-6 max-w-[70%] text-white [text-shadow:0_1px_8px_rgba(0,0,0,0.6)]">
          <span className="block truncate text-xl font-extrabold">{entry.name}</span>
          <span className="text-[13px] font-semibold">{folderLabel}</span>
        </div>

        {failed ? (
          <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-8 text-center text-[15px] font-bold text-white">
            This browser can’t play this video. Download it to watch it on your computer.
          </div>
        ) : null}

        <div className="absolute inset-x-5 bottom-[18px] flex flex-col gap-2.5 rounded-[22px] bg-[rgba(12,13,17,0.62)] px-[18px] py-3.5 text-white backdrop-blur-[20px]">
          <div className="flex items-center gap-3 text-[13px] font-bold tabular-nums">
            <span>{formatTime(time)}</span>
            <Scrubber
              label="Video position"
              value={time}
              max={duration}
              buffered={buffered}
              tone="light"
              onSeek={(value) => {
                if (videoRef.current) videoRef.current.currentTime = value;
                setTime(value);
              }}
            />
            <span>{formatTime(duration)}</span>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Back 10 seconds" onClick={() => skip(-10)} className="flex size-[42px] items-center justify-center rounded-full bg-white/12 transition-colors hover:bg-white/20">
              <SkipIcon forward={false} />
            </button>
            <button
              type="button"
              aria-label={playing ? "Pause" : "Play"}
              onClick={toggle}
              className="flex size-[52px] items-center justify-center rounded-full bg-white text-[#111318] transition-transform active:scale-95"
            >
              {playing ? <Pause className="size-5 fill-current" /> : <Play className="ml-0.5 size-5 fill-current" />}
            </button>
            <button type="button" aria-label="Forward 10 seconds" onClick={() => skip(10)} className="flex size-[42px] items-center justify-center rounded-full bg-white/12 transition-colors hover:bg-white/20">
              <SkipIcon forward />
            </button>
            <span className="flex-1" />
            <button
              type="button"
              aria-label={`Speed, ${speed}×`}
              onClick={() => {
                const nextSpeed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!;
                setSpeed(nextSpeed);
                if (videoRef.current) videoRef.current.playbackRate = nextSpeed;
              }}
              className="flex h-[38px] min-w-[38px] items-center justify-center rounded-full bg-white/12 px-2.5 text-[13px] font-extrabold transition-colors hover:bg-white/20"
            >
              {speed}×
            </button>
            <button
              type="button"
              aria-label="Full screen"
              onClick={() => void stageRef.current?.requestFullscreen?.().catch(() => undefined)}
              className="flex size-[38px] items-center justify-center rounded-full bg-white/12 transition-colors hover:bg-white/20"
            >
              <Maximize2 className="size-4" />
            </button>
          </div>
        </div>
      </div>

      {videos.length > 1 ? (
        <aside className="hidden w-[300px] shrink-0 flex-col gap-2.5 overflow-y-auto @3xl/files:flex">
          <span className="px-1 pt-1.5 text-[15px] font-extrabold">In this folder</span>
          {videos.map((video) => {
            const active = video.path === entry.path;
            return (
              <button
                key={video.path}
                type="button"
                aria-current={active ? "true" : undefined}
                onClick={() => onOpen(video)}
                className={cn(
                  "flex items-center gap-3 rounded-[18px] p-2 text-left transition-colors",
                  active ? "bg-accent-soft" : "hover:bg-hover",
                )}
              >
                <span className="flex h-[58px] w-24 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-fg-2">
                  <Film className="size-6" />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className={cn("truncate text-sm font-extrabold", active && "text-accent-ink")}>{video.name}</span>
                  <span className="text-xs font-semibold text-fg-2">
                    {active ? (playing ? "Playing" : "Paused") : typeof video.sizeBytes === "number" ? formatFileSize(video.sizeBytes) : ""}
                    {active && duration ? ` · ${formatTime(duration)}` : ""}
                  </span>
                </span>
              </button>
            );
          })}
        </aside>
      ) : null}
    </div>
  );
}
