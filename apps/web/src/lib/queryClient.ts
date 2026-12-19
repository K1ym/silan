/**
 * Shared TanStack QueryClient for Silan v0.4 Web Shell.
 * Disables window-focus refetch storms (WS cursor stream keeps cache fresh)
 * and skips retries on deterministic 4xx auth / not-found / shredded responses.
 */

import { QueryClient } from "@tanstack/react-query";
import { SilanApiError } from "@/api/silanTransport";

const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 404, 409, 410]);

export function createSilanQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retry: (failureCount, error) => {
          if (error instanceof SilanApiError && NON_RETRYABLE_STATUSES.has(error.status)) {
            return false;
          }
          return failureCount < 1;
        },
      },
      mutations: {
        retry: false,
      },
    },
  });
}

export const silanQueryClient = createSilanQueryClient();
