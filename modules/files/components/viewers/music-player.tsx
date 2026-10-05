"use client";

import { Music, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { formatFileSize } from "@/modules/files/components/file-manager-presenters";
import { AUDIO_EXTS, siblingsOfKind, type FileViewerProps } from "@/modules/files/components/viewers/file-viewer";
import { formatTime, Scrubber } from "@/modules/files/components/viewers/media-controls";
import { useRef, useState, type ReactNode } from "react";

// "Music player" from the canvas: the song on the left, the folder as the
// playlist on the right. There is no cover art to read yet, so the cover is
// drawn.

type RepeatMode = "off" | "all" | "one";

function titleOf(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

function Equalizer() {
  return (
    <span aria-label="Playing" className="flex h-3.5 w-[18px] items-end gap-0.5">
      {[0, 0.2, 0.4, 0.1].map((delay) => (
        <span key={delay} className="animate-homeio-eq h-3.5 w-[3px] rounded-[1px] bg-accent-fill" style={{ animationDelay: `${delay}s` }} />
      ))}
    </span>
  );
}

function RoundButton({
  label,
  onClick,
  active,
  children,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex size-11 items-center justify-center rounded-full transition-colors hover:bg-hover [&_svg]:size-5",
        active ? "text-accent-ink" : "text-fg",
      )}
    >
      {children}
    </button>
  );
}

export function MusicPlayer({ entry, assetUrl, siblings, folderLabel, onOpen }: FileViewerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>("off");
  const [failed, setFailed] = useState<string | null>(null);
  const songs = siblingsOfKind(siblings, AUDIO_EXTS);
  const index = songs.findIndex((song) => song.path === entry.path);
  const folderName = folderLabel.split(" › ").pop() ?? folderLabel;

  function step(direction: 1 | -1) {
    if (songs.length === 0) return null;
    if (shuffle && songs.length > 1) {
      let pick = index;
      while (pick === index) pick = Math.floor(Math.random() * songs.length);
      return songs[pick]!;
    }
    const nextIndex = index + direction;
    if (nextIndex >= 0 && nextIndex < songs.length) return songs[nextIndex]!;
    if (repeat === "all") return songs[direction === 1 ? 0 : songs.length - 1]!;
    return null;
  }

  function toggle() {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => undefined);
    else audio.pause();
  }

  function previous() {
    const audio = audioRef.current;
    // Like every player: back to the start first, then the previous song.
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    const song = step(-1);
    if (song) onOpen(song);
  }

  function next() {
    const song = step(1);
    if (song) onOpen(song);
  }

  return (
    <div
      className="flex min-h-0 flex-1 gap-7 rounded-[22px] bg-bg px-8 py-7"
      onKeyDown={(event) => {
        if (event.key === " " && (event.target as HTMLElement).tagName !== "BUTTON") {
          event.preventDefault();
          toggle();
        }
      }}
    >
      <div className="flex min-h-0 w-full max-w-[400px] shrink-0 flex-col gap-[18px]">
        {/* The cover gives way first when the window is short. */}
        <div
          aria-hidden="true"
          className="flex aspect-square min-h-0 max-w-full flex-[0_1_400px] items-center self-start justify-center rounded-[28px] bg-[linear-gradient(140deg,#1A66E0_0%,#6D3FD0_100%)] text-white shadow-[0_24px_50px_rgba(0,0,0,0.25)]"
        >
          <Music className={cn("size-24 opacity-90", playing && "animate-homeio-float")} />
        </div>
        <div className="flex flex-col gap-1">
          <h1 className="truncate text-[28px] leading-tight font-extrabold tracking-[-0.02em]">{titleOf(entry.name)}</h1>
          <span className="truncate text-[15px] font-semibold text-fg-2">{folderLabel}</span>
        </div>
        <div className="flex flex-col gap-1.5">
          <Scrubber
            label="Song position"
            value={time}
            max={duration}
            tone="accent"
            onSeek={(value) => {
              if (audioRef.current) audioRef.current.currentTime = value;
              setTime(value);
            }}
          />
          <div className="flex justify-between text-[13px] font-bold text-fg-2 tabular-nums">
            <span>{formatTime(time)}</span>
            <span>{duration ? `-${formatTime(duration - time)}` : "0:00"}</span>
          </div>
        </div>
        <div className="flex items-center justify-center gap-3.5">
          <RoundButton label="Shuffle" active={shuffle} onClick={() => setShuffle((value) => !value)}>
            <Shuffle />
          </RoundButton>
          <RoundButton label="Previous" onClick={previous}>
            <SkipBack className="fill-current" />
          </RoundButton>
          <button
            type="button"
            aria-label={playing ? "Pause" : "Play"}
            onClick={toggle}
            className="flex size-16 items-center justify-center rounded-full bg-accent-fill text-white shadow-[0_10px_24px_rgba(26,102,224,0.4)] transition-transform active:scale-95"
          >
            {playing ? <Pause className="size-6 fill-current" /> : <Play className="ml-1 size-6 fill-current" />}
          </button>
          <RoundButton label="Next" onClick={next}>
            <SkipForward className="fill-current" />
          </RoundButton>
          <RoundButton
            label={repeat === "one" ? "Repeat this song" : repeat === "all" ? "Repeat all" : "Repeat"}
            active={repeat !== "off"}
            onClick={() => setRepeat((mode) => (mode === "off" ? "all" : mode === "all" ? "one" : "off"))}
          >
            {repeat === "one" ? <Repeat1 /> : <Repeat />}
          </RoundButton>
        </div>
        {failed === entry.path ? (
          <p className="text-center text-sm font-bold text-danger-ink">This browser can’t play this file.</p>
        ) : null}
      </div>

      <div className="hidden min-w-0 flex-1 flex-col gap-2 overflow-y-auto @4xl/files:flex">
        <div className="flex items-baseline justify-between gap-3 px-3.5 pb-1.5">
          <h2 className="truncate text-base font-extrabold">{folderName}</h2>
          <span className="shrink-0 text-[13px] font-semibold text-fg-2">
            {songs.length === 1 ? "1 song" : `${songs.length} songs`}
          </span>
        </div>
        <ol className="flex flex-col rounded-[20px] bg-surface p-2 shadow-[var(--shadow-hairline)]">
          {songs.map((song, position) => {
            const active = song.path === entry.path;
            return (
              <li key={song.path}>
                <button
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={() => onOpen(song)}
                  className={cn(
                    "flex h-[50px] w-full items-center gap-3.5 rounded-[14px] px-3.5 text-left text-[15px] transition-colors",
                    active ? "bg-accent-soft font-extrabold text-accent-ink" : "font-semibold hover:bg-hover",
                  )}
                >
                  <span className="flex w-[18px] shrink-0 justify-center text-[13px] text-fg-2">
                    {active && playing ? <Equalizer /> : position + 1}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{titleOf(song.name)}</span>
                  <span className="shrink-0 text-[13px] font-semibold text-fg-2 tabular-nums">
                    {active && duration ? formatTime(duration) : typeof song.sizeBytes === "number" ? formatFileSize(song.sizeBytes) : ""}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      <audio
        ref={audioRef}
        src={assetUrl(entry.path)}
        autoPlay
        preload="metadata"
        loop={repeat === "one"}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
        onLoadedMetadata={(event) => {
          setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0);
          setTime(0);
        }}
        onError={() => setFailed(entry.path)}
        onEnded={next}
        className="hidden"
      />
    </div>
  );
}
