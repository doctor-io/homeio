/* @vitest-environment jsdom */

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AppProviders } from "@/components/providers/app-providers";
import { queryKeys } from "@/lib/shared/query-keys";

function Probe() {
  const queryClient = useQueryClient();
  return <div data-testid="probe">{queryClient ? "ready" : "missing"}</div>;
}

describe("AppProviders", () => {
  it("provides a QueryClient context", () => {
    render(
      <AppProviders>
        <Probe />
      </AppProviders>,
    );

    expect(screen.getByTestId("probe").textContent).toBe("ready");
  });
});

describe("AppProviders session watch", () => {
  it("re-asks for the current user when an API call answers 401", async () => {
    let meCalls = 0;
    window.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/me") meCalls += 1;
      return new Response("{}", { status: url.includes("channel") || url.includes("/api/auth/") ? 401 : 200 });
    }) as typeof fetch;

    function CurrentUser() {
      useQuery({ queryKey: queryKeys.currentUser, queryFn: () => window.fetch("/me").then(() => "user") });
      return null;
    }
    render(
      <AppProviders>
        <CurrentUser />
      </AppProviders>,
    );
    await waitFor(() => expect(meCalls).toBe(1));

    await window.fetch("/api/auth/login");
    expect(meCalls).toBe(1);

    await window.fetch("/api/v1/system/updates/channel");
    await waitFor(() => expect(meCalls).toBe(2));
  });
});
