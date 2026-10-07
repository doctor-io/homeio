/* @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";
import { FreeUpDialog, uploadThatWontFit } from "@/modules/files/components/dialogs/free-up-space";

const GB = 1024 ** 3;
let posted: unknown = null;

beforeEach(() => {
  posted = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posted = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ data: { done: [] } }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          data: {
            trash: { count: 312, bytes: 18 * GB },
            oldDownloads: { count: 41, bytes: 41 * GB },
            unusedImages: { bytes: 22 * GB },
            biggest: [{ path: "Media/Films/Interstellar (2014).mkv", bytes: 14 * GB }],
          },
        }),
        { status: 200 },
      );
    }),
  );
});

describe("Free up space", () => {
  it("ticks what is safe, leaves the user's downloads alone, and frees only that", async () => {
    const onClose = vi.fn();
    render(<FreeUpDialog space={{ percent: 98, freeBytes: 9 * GB, totalBytes: 476 * GB }} onClose={onClose} onShowPath={vi.fn()} />, {
      wrapper: createWrapper(createTestQueryClient()),
    });
    expect(await screen.findByText("Empty the Trash")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: /Old downloads/ }) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText("Interstellar (2014).mkv")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Free 40 GB" }));
    await waitFor(() => expect(posted).toEqual({ trash: true, unusedImages: true }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("stops an upload that can't fit before it starts", () => {
    const file = new File(["x"], "IMG_5120.mov");
    Object.defineProperty(file, "size", { value: 12 * GB });
    expect(uploadThatWontFit([file], 9 * GB)).toEqual({ name: "IMG_5120.mov", needsBytes: 12 * GB });
    expect(uploadThatWontFit([file], 20 * GB)).toBeNull();
    expect(uploadThatWontFit([file], null)).toBeNull();
  });
});
