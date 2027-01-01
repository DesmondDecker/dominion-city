const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_STALE_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 100;
const EXCLUDED_ENDPOINTS = new Set([
  'auth-login',
  'bootstrap',
  'health',
  'performance-metrics',
  'visitor-registrations',
]);
const responseCache = new Map();
const inFlightRequests = new Map();
const originalFetchKey = Symbol.for('dominion.apiCache.originalFetch');

function requestDetails(input, init = {}) {
  const request = input instanceof Request ? input : null;
  const url = new URL(request ? request.url : input, window.location.href);
  const method = (init.method || request?.method || 'GET').toUpperCase();
  const headers = new Headers(request?.headers);
  new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  const endpoint = url.pathname.match(/^\/api\/([a-z0-9-]+)$/i)?.[1];
  return { url, method, headers, endpoint };
}

function cacheKey(url, headers) {
  const query = url.searchParams.toString();
  const requestUrl = `${url.origin}${url.pathname}${query ? `?${query}` : ''}${url.hash}`;
  return `${requestUrl}\n${headers.get('Authorization') || ''}`;
}

function trimCache() {
  while (responseCache.size > MAX_CACHE_ENTRIES) {
    responseCache.delete(responseCache.keys().next().value);
  }
}

function fetchAndCache(originalFetch, input, init, key) {
  const request = Promise.resolve(originalFetch(input, init))
    .then((response) => {
      const cacheControl = response.headers.get('Cache-Control') || '';
      if (response.status === 200 && !/\bno-store\b/i.test(cacheControl)) {
        const now = Date.now();
        responseCache.set(key, {
          response: response.clone(),
          expiresAt: now + CACHE_TTL_MS,
          staleUntil: now + CACHE_TTL_MS + MAX_STALE_MS,
        });
        trimCache();
      } else if (/\bno-store\b/i.test(cacheControl)) {
        responseCache.delete(key);
      }
      return response;
    })
    .finally(() => inFlightRequests.delete(key));
  inFlightRequests.set(key, request);
  return request;
}

export function clearApiResponseCache() {
  responseCache.clear();
}

export function installApiResponseCache() {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return () => {};
  if (window.fetch[originalFetchKey]) return () => {};

  const originalFetch = window.fetch.bind(window);
  const cachedFetch = async (input, init = {}) => {
    let details;
    try {
      details = requestDetails(input, init);
    } catch {
      return originalFetch(input, init);
    }

    const { url, method, headers, endpoint } = details;
    if (method !== 'GET') {
      if (endpoint !== 'performance-metrics') clearApiResponseCache();
      return originalFetch(input, init);
    }
    if (url.origin !== window.location.origin || !endpoint || EXCLUDED_ENDPOINTS.has(endpoint)) {
      return originalFetch(input, init);
    }
    if (headers.get('Cache-Control')?.toLowerCase().includes('no-cache')) {
      return originalFetch(input, init);
    }

    const key = cacheKey(url, headers);
    const cached = responseCache.get(key);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      responseCache.delete(key);
      responseCache.set(key, cached);
      return cached.response.clone();
    }
    if (cached && cached.staleUntil > now) {
      responseCache.delete(key);
      responseCache.set(key, cached);
      if (!inFlightRequests.has(key)) {
        fetchAndCache(originalFetch, input, init, key).catch(() => {});
      }
      return cached.response.clone();
    }
    if (cached) responseCache.delete(key);

    const inFlight = inFlightRequests.get(key);
    if (inFlight) return (await inFlight).clone();

    return fetchAndCache(originalFetch, input, init, key);
  };
  cachedFetch[originalFetchKey] = originalFetch;
  window.fetch = cachedFetch;

  const clearOnTokenChange = (event) => {
    if (!event.key || event.key === 'token') clearApiResponseCache();
  };
  window.addEventListener('storage', clearOnTokenChange);
  return () => {
    window.removeEventListener('storage', clearOnTokenChange);
    if (window.fetch === cachedFetch) window.fetch = originalFetch;
    clearApiResponseCache();
  };
}
