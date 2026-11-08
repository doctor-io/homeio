"use client";

import { useSyncExternalStore } from "react";

/**
 * The song playing, outside any window: closing the music player keeps it
 * going ("Keeps playing when you close this window" on the board), and the
 * notification panel shows the same state with its own controls.
 */

export type Song = { path: string; name: string; url: string };
export type RepeatMode = "off" | "all" | "one";

export type NowPlaying = {
  queue: Song[];
  index: number;
  folderLabel: string;
  coverUrl: string | null;
  playing: boolean;
  time: number;
  duration: number;
  shuffle: boolean;
  repeat: RepeatMode;
  /** The path that failed to play, if the browser couldn't. */
  failed: string | null;
};

const EMPTY: NowPlaying = {
  queue: [],
  index: -1,
  folderLabel: "",
  coverUrl: null,
  playing: false,
  time: 0,
  duration: 0,
  shuffle: false,
  repeat: "off",
  failed: null,
};

let state = EMPTY;
const listeners = new Set<() => void>();
let audio: HTMLAudioElement | null = null;

/** play() is a promise in browsers, nothing in some test DOMs; a refusal (autoplay) is not an error. */
function start(player: HTMLAudioElement) {
  const result = player.play() as Promise<void> | undefined;
  void result?.catch(() => undefined);
}

function set(patch: Partial<NowPlaying>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function element() {
  if (audio) return audio;
  audio = document.createElement("audio");
  audio.preload = "metadata";
  audio.addEventListener("play", () => set({ playing: true }));
  audio.addEventListener("pause", () => set({ playing: false }));
  audio.addEventListener("timeupdate", () => set({ time: audio!.currentTime }));
  audio.addEventListener("loadedmetadata", () => set({ duration: Number.isFinite(audio!.duration) ? audio!.duration : 0, time: 0 }));
  audio.addEventListener("error", () => set({ failed: current()?.path ?? null, playing: false }));
  audio.addEventListener("ended", () => {
    if (state.repeat === "one") return;
    if (!nowPlaying.next()) set({ playing: false });
  });
  return audio;
}

export function current(snapshot: NowPlaying = state) {
  return snapshot.queue[snapshot.index] ?? null;
}

function load(index: number) {
  const song = state.queue[index];
  if (!song) return;
  const player = element();
  set({ index, time: 0, duration: 0, failed: null });
  player.src = song.url;
  player.loop = state.repeat === "one";
  start(player);
}

function pick(direction: 1 | -1) {
  const { queue, index, shuffle, repeat } = state;
  if (queue.length === 0) return -1;
  if (shuffle && queue.length > 1) {
    let next = index;
    while (next === index) next = Math.floor(Math.random() * queue.length);
    return next;
  }
  const next = index + direction;
  if (next >= 0 && next < queue.length) return next;
  if (repeat === "all") return direction === 1 ? 0 : queue.length - 1;
  return -1;
}

export const nowPlaying = {
  /** Plays `queue[index]`, unless that song is already the one playing. */
  play(queue: Song[], index: number, folderLabel: string, coverUrl: string | null) {
    const same = current()?.path === queue[index]?.path;
    set({ queue, folderLabel, coverUrl });
    if (!same) load(index);
    else set({ index });
  },
  playAt(index: number) {
    load(index);
  },
  toggle() {
    const player = element();
    if (player.paused) start(player);
    else player.pause();
  },
  /** Like every player: back to the start first, then the previous song. */
  previous() {
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    const index = pick(-1);
    if (index >= 0) load(index);
  },
  next() {
    const index = pick(1);
    if (index < 0) return false;
    load(index);
    return true;
  },
  seek(time: number) {
    if (audio) audio.currentTime = time;
    set({ time });
  },
  setShuffle(shuffle: boolean) {
    set({ shuffle });
  },
  setRepeat(repeat: RepeatMode) {
    if (audio) audio.loop = repeat === "one";
    set({ repeat });
  },
  stop() {
    audio?.pause();
    audio?.removeAttribute("src");
    audio?.load();
    set({ ...EMPTY, shuffle: state.shuffle, repeat: state.repeat });
  },
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useNowPlaying() {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => EMPTY,
  );
}
