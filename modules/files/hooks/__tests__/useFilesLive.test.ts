/* @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { createWrapper } from "@/test/query-client-wrapper";
import { invalidateFolder, useFolderWatch } from "@/modules/files/hooks/useFilesLive";

describe("invalidateFolder", () => {
  it("refreshes every listing of the folder, and Favorites", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    invalidateFolder(client, "Documents");
    expect(spy).toHaveBeenCalledWith({ queryKey: ["files", "list", "Documents"] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["files", "favorites"] });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("also refreshes the Trash summary for the Trash", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    invalidateFolder(client, "Trash");
    expect(spy).toHaveBeenCalledWith({ queryKey: ["files", "trash", "summary"] });
  });
});

describe("useFolderWatch", () => {
  it("closes while the tab is hidden, then refreshes the folder", () => {
    const sources: (EventTarget & { close: () => void })[] = [];
    vi.stubGlobal(
      "EventSource",
      class extends EventTarget {
        close = vi.fn();
        constructor() {
          super();
          sources.push(this);
        }
      },
    );
    const setVisibility = (state: "visible" | "hidden") =>
      act(() => {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
        document.dispatchEvent(new Event("visibilitychange"));
      });
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    setVisibility("visible");
    renderHook(() => useFolderWatch(["Documents"]), { wrapper: createWrapper(client) });
    sources[0].dispatchEvent(new Event("open"));
    expect(spy).not.toHaveBeenCalled();

    setVisibility("hidden");
    expect(sources[0].close).toHaveBeenCalled();
    expect(sources).toHaveLength(1);

    setVisibility("visible");
    sources[1].dispatchEvent(new Event("open"));
    expect(spy).toHaveBeenCalledWith({ queryKey: ["files", "list", "Documents"] });
  });
});
