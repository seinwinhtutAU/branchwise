import {
  useQuery,
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import { queryEnabled, usePageActive } from "@renderer/lib/pageActive";

/**
 * Wrapper around `useQuery` for kept-alive wholesale pages.
 * Pauses automatic background refetches when the tab is hidden (`usePageActive()`)
 * and lets callers forward TanStack Query's `signal` into `fetchJson`.
 */
export function useWholesaleQuery<
  TQueryFnData = unknown,
  TError = Error,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): UseQueryResult<TData, TError> {
  const pageActive = usePageActive();
  const enabledOption = options.enabled;
  const resolvedEnabled =
    typeof enabledOption === "function"
      ? (query: Parameters<typeof enabledOption>[0]) =>
          pageActive && enabledOption(query)
      : queryEnabled(enabledOption ?? true, pageActive);

  return useQuery({
    ...options,
    enabled: resolvedEnabled,
  });
}
