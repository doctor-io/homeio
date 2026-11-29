"use client";

import { useEffect, useRef, useState } from "react";

// Long enough to read as a change rather than a flicker; the image is already
// preloaded by the time the fade starts, so the wait is the animation.
const WALLPAPER_FADE_MS = 900;

/**
 * The desktop background. A changed wallpaper (a new choice, or the Homeio
 * wallpaper switching to its dark version with the theme) cross-fades in once
 * it has loaded. The first one is assigned outright: fading into it would
 * animate a change nobody made, on every reload.
 */
export function DesktopWallpaper({
  src,
  ready,
  animate,
}: {
  src: string;
  /** False until the saved appearance has arrived. */
  ready: boolean;
  animate: boolean;
}) {
  const [shown, setShown] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<string | null>(null);
  const [fading, setFading] = useState(false);
  const transition = useRef(0);

  useEffect(() => {
    if (!ready) return;
    if (shown === null) {
      setShown(src);
      return;
    }
    if (src === shown) return;

    transition.current += 1;
    const id = transition.current;
    if (!animate) {
      setShown(src);
      setIncoming(null);
      setFading(false);
      return;
    }

    let frame = 0;
    let finish = 0;
    const start = () => {
      if (id !== transition.current) return;
      setIncoming(src);
      setFading(false);
      frame = window.requestAnimationFrame(() => {
        if (id === transition.current) setFading(true);
      });
      finish = window.setTimeout(() => {
        if (id !== transition.current) return;
        setShown(src);
        setIncoming(null);
        setFading(false);
      }, WALLPAPER_FADE_MS + 80);
    };

    // decode() waits until the bitmap is ready off the main thread, so the
    // fade never starts with a frame stuck decoding a big photo.
    const preload = new Image();
    preload.src = src;
    preload.decode().then(start, start);

    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(finish);
    };
  }, [animate, ready, shown, src]);

  const layer = "absolute inset-0 size-full object-cover";
  // The old wallpaper stays opaque underneath: fading both halves would dip
  // through the background colour halfway.
  return (
    <div aria-hidden className="absolute inset-0 bg-bg">
      {/* eslint-disable-next-line @next/next/no-img-element -- full-screen background, some served by the API */}
      {shown ? <img src={shown} alt="" decoding="async" className={layer} /> : null}
      {incoming ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={incoming}
          alt=""
          decoding="async"
          className={layer}
          style={{
            opacity: fading ? 1 : 0,
            willChange: "opacity",
            transition: animate ? `opacity ${WALLPAPER_FADE_MS}ms ease-out` : undefined,
          }}
        />
      ) : null}
    </div>
  );
}
