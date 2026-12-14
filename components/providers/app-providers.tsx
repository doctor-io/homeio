"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Toaster } from "@/components/ui/sonner";
import { queryKeys } from "@/lib/shared/query-keys";
import { ElevationProvider } from "@/modules/auth/elevation/elevation-provider";

export function AppProviders({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 5_000,
            gcTime: 5 * 60_000,
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      }),
  );

  // Any API 401 means the session may be gone: re-ask /api/auth/me so the
  // desktop shell's existing redirect to /login runs instead of a bare error.
  useEffect(() => {
    const originalFetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await originalFetch(...args);
      if (response.status === 401) {
        const input = args[0];
        const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
        // /api/auth/* answers 401 on its own (wrong password, signed out): re-asking from there would loop.
        if (url.origin === window.location.origin && url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/auth/")) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.currentUser });
        }
      }
      return response;
    };
    return () => {
      window.fetch = originalFetch;
    };
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <ElevationProvider>
        {children}
        <Toaster position="bottom-center" offset="5.75rem" />
      </ElevationProvider>
    </QueryClientProvider>
  );
}
