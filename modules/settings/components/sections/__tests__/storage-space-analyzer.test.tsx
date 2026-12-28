/* @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";
import type { StorageAnalysisJob } from "@/lib/shared/contracts/storage-analysis";
import { StorageSpaceAnalyzer } from "@/modules/settings/components/sections/storage-space-analyzer";

afterEach(() => vi.unstubAllGlobals());

const job: StorageAnalysisJob = {
  id: "1", path: [], status: "completed", entriesScanned: 40,
  result: {
    path: [], totalBytes: 100e9, folders: [{ name: "AppData", bytes: 75e9 }], otherFolderBytes: 0, otherFolderCount: 0, filesBytes: 25e9, filesCount: 3,
    entriesScanned: 40, skipped: { links: 0, mounts: 0, unreadable: 1, special: 0, depthLimited: 0, hardLinks: 0 }, limit: null, completedAt: "2026-12-28T14:32:00Z",
  },
};

it("measures on request, then opens a folder", async () => {
  const sent: unknown[] = [];
  let current: StorageAnalysisJob | null = null;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") { sent.push(JSON.parse(String(init.body))); current = job; }
    return Response.json({ data: current });
  }));
  render(<StorageSpaceAnalyzer />, { wrapper: createWrapper(createTestQueryClient()) });
  await waitFor(() => expect((screen.getByRole("button", { name: "Measure" }) as HTMLButtonElement).disabled).toBe(false));
  expect(sent).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Measure" }));
  fireEvent.click(await screen.findByRole("button", { name: "Open AppData" }));
  expect(screen.getByText("75%")).toBeTruthy();
  expect(screen.getByText(/real sizes may be bigger/)).toBeTruthy();
  await waitFor(() => expect(sent).toEqual([{ path: [] }, { path: ["AppData"] }]));
});
