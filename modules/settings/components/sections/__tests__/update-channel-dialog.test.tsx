/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UpdateChannelDialog } from "@/modules/settings/components/sections/update-channel-dialog";

afterEach(() => vi.restoreAllMocks());

describe("UpdateChannelDialog", () => {
  it("saves the picked channel and closes", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ data: { channel: "beta", disabledReason: null } }),
    );
    const onOpenChange = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <UpdateChannelDialog saved="stable" onOpenChange={onOpenChange} />
      </QueryClientProvider>,
    );

    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Beta/ }));
    fireEvent.click(save);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/v1/system/updates/channel");
    expect(init).toMatchObject({ method: "PUT", body: JSON.stringify({ channel: "beta" }) });
  });
});
