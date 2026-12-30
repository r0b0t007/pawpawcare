// React Query defaults for the app.
//
// - A refused refresh token (SESSION_EXPIRED) is final, so retrying it only
//   delays the logout that DataContext runs; anything else gets two more tries.
// - networkMode: 'always' ensures queries never sit indefinitely in
//   status='pending', fetchStatus='paused' (where isLoading=false and
//   isError=false would make screens show false empty states like "Add your
//   first pet" or hang pull-to-refresh spinners while offline). Requests fail
//   quickly through netFetch and render each screen's error/retry UI instead.
// - refetchOnReconnect: true stays explicitly enabled (networkMode: 'always'
//   otherwise disables it) so NetInfo's onlineManager reconnect event still
//   refetches mounted useQuery observers (Pets tab, Vault, Community,
//   Notifications, Invites) when connectivity returns.
export const MAX_QUERY_RETRIES = 2;

export const retryQuery = (failureCount, error) =>
  error?.message !== 'SESSION_EXPIRED' && failureCount < MAX_QUERY_RETRIES;

export const QUERY_CLIENT_DEFAULTS = {
  queries: {
    staleTime: 1000 * 60 * 5,
    retry: retryQuery,
    networkMode: 'always',
    refetchOnReconnect: true,
  },
};
