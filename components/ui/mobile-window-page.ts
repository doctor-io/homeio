"use client";

import { createContext, useContext, useLayoutEffect, type Dispatch, type SetStateAction } from "react";

export type MobileWindowPage = { title: string; onBack: () => void };

export const MobileWindowPageContext = createContext<Dispatch<SetStateAction<MobileWindowPage | null>> | null>(null);

/**
 * Registers the tool's current child page with its window. `identity` tells
 * two pages with the same title apart (Files at /foo/foo, then /foo), so a
 * reset to the first screen keeps stepping back instead of stalling.
 */
export function useMobileWindowPage(title: string | null, onBack: () => void, identity?: string) {
  const setPage = useContext(MobileWindowPageContext);
  useLayoutEffect(() => {
    if (!setPage || title === null) return;
    setPage({ title, onBack });
    return () => setPage(null);
  }, [onBack, setPage, title, identity]);

  return setPage !== null && title !== null;
}
