/* @vitest-environment jsdom */

import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DesktopTour, useDesktopTour } from "@/modules/shell/components/desktop-tour";

function anchors(labels: string[]) {
  document.body.innerHTML = labels
    .map((label) =>
      label === "apps"
        ? `<div data-tour="launcher">grid</div>`
        : `<button aria-label="${label}">${label}</button>`,
    )
    .join("");
}

describe("DesktopTour", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("walks the interface itself, one anchor at a time", () => {
    anchors(["apps", "App Store", "Files", "Settings"]);
    render(<DesktopTour open onClose={vi.fn()} />);

    expect(screen.getByText("Everything running, in one place")).toBeTruthy();

    fireEvent.click(screen.getByText("Next"));
    expect(screen.getByText("Install from the store")).toBeTruthy();
  });

  it("skips a stop whose anchor is not on screen", () => {
    // A server with the file manager hidden should not get a bubble pointing
    // at nothing.
    anchors(["apps", "Settings"]);
    render(<DesktopTour open onClose={vi.fn()} />);

    fireEvent.click(screen.getByText("Next"));
    expect(screen.getByText("The rest lives in Settings")).toBeTruthy();
  });

  it("is centred once, not twice, or it leaves the left edge of a small screen", () => {
    // Tailwind's translate and the inline transform add up instead of replacing each other.
    anchors(["apps"]);
    render(<DesktopTour open onClose={vi.fn()} />);

    const bubble = screen.getByTestId("tour-bubble");
    expect(bubble.style.transform).toContain("-50%");
    expect(bubble.className).not.toContain("translate-x");
  });

  it("records it against the account, not the browser", () => {
    // Stored per user so a phone or a second laptop does not replay an
    // introduction someone already sat through.
    anchors(["apps"]);
    const onClose = vi.fn();
    render(<DesktopTour open onClose={onClose} />);

    // A single stop makes the first button the last one.
    fireEvent.click(screen.getByText("Done"));

    expect(onClose).toHaveBeenCalled();
    expect(globalThis.fetch).toHaveBeenCalledWith("/api/v1/system/tour", {
      method: "POST",
    });
  });

  it("lets someone leave without finishing", () => {
    anchors(["apps", "App Store"]);
    const onClose = vi.fn();
    render(<DesktopTour open onClose={onClose} />);

    fireEvent.click(screen.getByText("Skip"));

    expect(onClose).toHaveBeenCalled();
    // Skipping counts as seen: offering it again on every load is the thing
    // that makes tours annoying.
    expect(globalThis.fetch).toHaveBeenCalledWith("/api/v1/system/tour", {
      method: "POST",
    });
  });

  it("renders nothing when no anchor exists at all", () => {
    render(<DesktopTour open onClose={vi.fn()} />);
    expect(screen.queryByTestId("desktop-tour")).toBeNull();
  });

  it("renders no overlay at all while suppressed, even when open", () => {
    // Settings (e.g. HA Approve) is on screen: the full-screen tour overlay
    // must not cover it, however the open flag got set.
    anchors(["apps", "App Store", "Files", "Settings"]);
    const { rerender } = render(<DesktopTour open suppressed onClose={vi.fn()} />);
    expect(screen.queryByTestId("desktop-tour")).toBeNull();

    // Suppression defers rather than cancels: once it lifts, the tour shows.
    rerender(<DesktopTour open onClose={vi.fn()} />);
    expect(screen.getByTestId("desktop-tour")).toBeTruthy();
  });

  it("defers the first-run tour while Settings is open, then offers it after", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ suppressed }: { suppressed: boolean }) =>
        useDesktopTour({ hasSeenTour: false, isReady: true, suppressed }),
      { initialProps: { suppressed: true } },
    );

    // Well past the usual delay: opening Settings quickly must not be
    // followed by the tour landing on top of it.
    act(() => vi.advanceTimersByTime(10_000));
    expect(result.current.isOpen).toBe(false);
    // Deferred, not dismissed: nothing was recorded as seen.
    expect(globalThis.fetch).not.toHaveBeenCalled();

    rerender({ suppressed: false });
    act(() => vi.advanceTimersByTime(1_800));
    expect(result.current.isOpen).toBe(true);
  });

  it("hides an already-open tour when Settings opens, without marking it seen", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ suppressed }: { suppressed: boolean }) =>
        useDesktopTour({ hasSeenTour: false, isReady: true, suppressed }),
      { initialProps: { suppressed: false } },
    );

    act(() => vi.advanceTimersByTime(1_800));
    expect(result.current.isOpen).toBe(true);

    rerender({ suppressed: true });
    expect(result.current.isOpen).toBe(false);
    expect(globalThis.fetch).not.toHaveBeenCalled();

    // And it comes back once Settings closes, rather than being lost.
    rerender({ suppressed: false });
    act(() => vi.advanceTimersByTime(1_800));
    expect(result.current.isOpen).toBe(true);
  });
});
