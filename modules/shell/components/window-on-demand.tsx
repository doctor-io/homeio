"use client";

import { Spinner } from "@/components/ui/progress";
import { useEffect, useState, type ReactNode } from "react";

type Content<P> = (props: P) => ReactNode;

/**
 * A window's content, downloaded the first time it opens.
 *
 * Not React.lazy: that one remembers a failed download for good, so after a cut
 * connection "Reload" in the crash card could never work. Here a remount tries again.
 */
export function onDemand<P extends object>(load: () => Promise<Content<P> | ((props?: P) => ReactNode)>) {
  let Loaded: Content<P> | null = null;

  return function OnDemand(props: P) {
    const [, setReady] = useState(false);
    const [failure, setFailure] = useState<{ error: unknown } | null>(null);

    useEffect(() => {
      if (Loaded) return;
      let cancelled = false;
      load().then(
        (component) => {
          Loaded = component;
          if (!cancelled) setReady(true);
        },
        (error: unknown) => {
          if (!cancelled) setFailure({ error });
        },
      );
      return () => {
        cancelled = true;
      };
    }, []);

    // The window's crash card takes it from here.
    if (failure) throw failure.error;
    if (Loaded) return <Loaded {...props} />;
    return (
      // Held back a moment: on a local network the content is there first.
      <div className="flex h-full animate-[homeio-fade-in_150ms_200ms_both] items-center justify-center">
        <Spinner size={28} />
      </div>
    );
  };
}
