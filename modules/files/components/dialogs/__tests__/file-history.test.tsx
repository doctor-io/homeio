/* @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";
import { FileHistorySettingsDialog } from "@/modules/files/components/dialogs/file-history-settings";
import { DEFAULT_FILE_HISTORY } from "@/lib/shared/contracts/file-history";

afterEach(() => vi.unstubAllGlobals());

it("asks before deleting versions when history is turned off", async () => {
  const sent: unknown[] = [];
  const data = { settings: { ...DEFAULT_FILE_HISTORY, enabled: true }, usedBytes: 300_000, entries: 4 };
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.body) sent.push(JSON.parse(String(init.body)));
    return Response.json({ data });
  }));
  const onClose = vi.fn();
  render(<FileHistorySettingsDialog onClose={onClose} />, { wrapper: createWrapper(createTestQueryClient()) });
  fireEvent.click(await screen.findByRole("switch", { name: "Version history" }));
  const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /Delete the versions/ }));
  fireEvent.click(save);
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(sent).toEqual([{ settings: { ...data.settings, enabled: false }, confirmed: true }]);
});
