"use client";

import { Music, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { formatFileSize } from "@/modules/files/components/file-manager-presenters";
import { AUDIO_EXTS, IMAGE_EXTS } from "@/lib/shared/media-types";
import { siblingsOfKind, type FileViewerProps } from "@/modules/files/components/viewers/file-viewer";
import type { FileEntry } from "@/modules/files/components/file-manager-presenters";
import { current, nowPlaying, useNowPlaying } from "@/lib/client/now-playing";
import { formatTime, Scrubber } from "@/modules/files/components/viewers/media-controls";
import { useEffect, type ReactNode } from "react";

// "Music player" from the canvas: the song on the left, the folder as the
// playlist on the right. The cover is the folder's own image (cover.jpg,
// folder.jpg…) when it has one. Playback lives in lib/client/now-playing, so
// closing this window keeps the music going.

/** The album's picture, as music folders usually keep it. */
export function findCover(entries: FileEntry[]) {
  const images = siblingsOfKind(entries, IMAGE_EXTS);
  return (
    images.find((entry) => /^(cover|folder|front|album(art)?)\.[a-z]+$/i.test(entry.name)) ??
    images.find((entry) => /cover|folder|front/i.test(entry.name)) ??
    null
  );
}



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
  const player = useNowPlaying();
  const songs = siblingsOfKind(siblings, AUDIO_EXTS);
  const folderName = folderLabel.split(" › ").pop() ?? folderLabel;
  const cover = findCover(siblings);
  const coverUrl = cover ? assetUrl(cover.path) : null;
  const playingNow = current(player);
  const { playing, time, duration, shuffle, repeat } = player;
  const ours = playingNow?.path === entry.path;

  // Opening a song plays it with its folder as the queue.
  useEffect(() => {
    const index = songs.findIndex((song) => song.path === entry.path);
    if (index < 0) return;
    nowPlaying.play(
      songs.map((song) => ({ path: song.path, name: song.name, url: assetUrl(song.path) })),
      index,
      folderLabel,
      coverUrl,
    );
    // Only when the opened song changes; the folder listing refreshing must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.path]);

  // Next, previous or the end of a song moves the queue; the window follows.
  useEffect(() => {
    if (!playingNow || playingNow.path === entry.path) return;
    const song = songs.find((candidate) => candidate.path === playingNow.path);
    if (song) onOpen(song);
  }, [entry.path, onOpen, playingNow, songs]);

  const toggle = () => nowPlaying.toggle();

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
        {coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- a file on this server, not an optimisable asset.
          <img
            src={coverUrl}
            alt=""
            className="aspect-square min-h-0 max-w-full flex-[0_1_400px] self-start rounded-[28px] object-cover shadow-[0_24px_50px_rgba(0,0,0,0.25)]"
          />
        ) : (
          <div
            aria-hidden="true"
            className="flex aspect-square min-h-0 max-w-full flex-[0_1_400px] items-center self-start justify-center rounded-[28px] bg-[linear-gradient(140deg,#1A66E0_0%,#6D3FD0_100%)] text-white shadow-[0_24px_50px_rgba(0,0,0,0.25)]"
          >
            <Music className={cn("size-24 opacity-90", playing && ours && "animate-homeio-float")} />
          </div>
        )}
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
            onSeek={(value) => nowPlaying.seek(value)}
          />
          <div className="flex justify-between text-[13px] font-bold text-fg-2 tabular-nums">
            <span>{formatTime(time)}</span>
            <span>{duration ? `-${formatTime(duration - time)}` : "0:00"}</span>
          </div>
        </div>
        <div className="flex items-center justify-center gap-3.5">
          <RoundButton label="Shuffle" active={shuffle} onClick={() => nowPlaying.setShuffle(!shuffle)}>
            <Shuffle />
          </RoundButton>
          <RoundButton label="Previous" onClick={() => nowPlaying.previous()}>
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
          <RoundButton label="Next" onClick={() => nowPlaying.next()}>
            <SkipForward className="fill-current" />
          </RoundButton>
          <RoundButton
            label={repeat === "one" ? "Repeat this song" : repeat === "all" ? "Repeat all" : "Repeat"}
            active={repeat !== "off"}
            onClick={() => nowPlaying.setRepeat(repeat === "off" ? "all" : repeat === "all" ? "one" : "off")}
          >
            {repeat === "one" ? <Repeat1 /> : <Repeat />}
          </RoundButton>
        </div>
        {player.failed === entry.path ? (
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
                  onClick={() => {
                    const queued = player.queue.findIndex((item) => item.path === song.path);
                    if (queued >= 0) nowPlaying.playAt(queued);
                    else onOpen(song);
                  }}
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
        <span className="px-3.5 pt-1 text-[13px] font-semibold text-fg-2">
          Keeps playing when you close this window. Controls stay in the notification panel.
        </span>
      </div>

    </div>
  );
}
