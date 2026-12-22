/* @vitest-environment jsdom */

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WindowCrashBoundary } from "@/modules/shell/components/window-crash-boundary";
import { onDemand } from "@/modules/shell/components/window-on-demand";

const Hello = ({ name }: { name: string }) => <p>Hello {name}</p>;

it("downloads the content once, when the window first opens", async () => {
  const load = vi.fn(async () => Hello);
  const Content = onDemand(load);
  expect(load).not.toHaveBeenCalled();

  const first = render(<Content name="Files" />);
  expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
  await screen.findByText("Hello Files");
  first.unmount();

  // Opened again: there at once, no loading state.
  render(<Content name="again" />);
  expect(screen.getByText("Hello again")).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(1);
});

it("tries again from the crash card after a failed download", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const load = vi.fn(async () => Hello);
  load.mockRejectedValueOnce(new Error("Failed to load chunk"));
  const Content = onDemand(load);
  render(
    <WindowCrashBoundary title="Files" icon="files" bare={false}>
      <Content name="Files" />
    </WindowCrashBoundary>,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Reload Files" }));
  await screen.findByText("Hello Files");
});
