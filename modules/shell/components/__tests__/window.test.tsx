/* @vitest-environment jsdom */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TASKBAR_CLEARANCE, Window } from "@/modules/shell/components/window";

function renderWindow(overrides: Partial<React.ComponentProps<typeof Window>> = {}) {
  const props = {
    id: "store",
    title: "App Store",
    icon: "app-store" as const,
    state: "open" as const,
    isFocused: true,
    zIndex: 100,
    onFocus: vi.fn(),
    onClose: vi.fn(),
    onMinimize: vi.fn(),
    onClosed: vi.fn(),
    ...overrides,
  };
  render(
    <Window {...props}>
      <div>content</div>
    </Window>,
  );
  return props;
}

describe("Window", () => {
  it("maximizes into the area above the floating taskbar", () => {
    renderWindow();

    fireEvent.click(screen.getByRole("button", { name: "Maximize" }));

    const style = screen.getByRole("dialog", { name: "App Store" }).getAttribute("style") ?? "";
    expect(style).toContain("top: 12px");
    expect(style).toContain("left: 12px");
    expect(style).toContain("right: 12px");
    expect(style).toContain(`bottom: ${TASKBAR_CLEARANCE}px`);
    expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy();
  });

  it("wires the title bar buttons", () => {
    const props = renderWindow();

    fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(props.onMinimize).toHaveBeenCalledOnce();
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it("stays mounted but hidden from assistive tech while minimized", () => {
    renderWindow({ state: "minimized" });

    const frame = screen.getByText("content").closest("section");
    expect(frame?.getAttribute("aria-hidden")).toBe("true");
    expect(frame?.dataset.state).toBe("minimized");
  });

  it("reports the end of its close animation", () => {
    const props = renderWindow({ state: "closing" });

    const frame = screen.getByRole("dialog", { name: "App Store" });
    // jsdom has no AnimationEvent, so React may listen for the prefixed name.
    fireEvent.animationEnd(frame);
    if (props.onClosed.mock.calls.length === 0) {
      fireEvent(frame, new Event("webkitAnimationEnd", { bubbles: true }));
    }

    expect(props.onClosed).toHaveBeenCalledOnce();
  });

  it("keeps a crash inside the window and reloads it", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let broken = true;
    function Content() {
      if (broken) throw new TypeError("Cannot read properties of undefined (reading 'size')");
      return <div>content</div>;
    }
    render(
      <Window id="files" title="Files" subtitle="/DATA/media" icon="files" state="open" isFocused zIndex={1}
        onFocus={vi.fn()} onClose={vi.fn()} onMinimize={vi.fn()} onClosed={vi.fn()}>
        <Content />
      </Window>,
    );

    expect(screen.getByRole("heading", { name: "Files stopped working" })).toBeTruthy();
    expect(screen.getByText(/while showing \/DATA\/media/)).toBeTruthy();
    expect(screen.getByText("TypeError: Cannot read properties of undefined (reading 'size')")).toBeTruthy();
    // The title bar still works, so the window can be closed.
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();

    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Reload Files" }));
    expect(screen.getByText("content")).toBeTruthy();
    error.mockRestore();
  });
});
