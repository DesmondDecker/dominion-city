const METRICS_ENDPOINT = '/api/performance-metrics';
const MAX_METRICS_PER_BATCH = 20;
const FLUSH_INTERVAL_MS = 30_000;
const ALLOWED_ROUTES = new Set([
  '/',
  '/login',
  '/setup',
  '/accept-invite',
  '/branches',
  '/territories',
  '/members',
  '/members/:id',
  '/call-center',
  '/checkin',
  '/welfare',
  '/welfare/:id',
  '/events',
  '/events/:id',
  '/departments',
  '/departments/new',
  '/departments/:id',
  '/admin',
  '/giving',
  '/pastoral-care',
  '/other',
]);
const ALLOWED_METRICS = new Set([
  'fcp',
  'lcp',
  'cls',
  'interaction_delay',
  'navigation_ttfb',
  'dom_interactive',
  'window_load',
  'route_ready',
]);

const pendingMetrics = new Map();
let flushTimer;
let observersStarted = false;
let clsValue = 0;
const observedApiEntries = new Set();

function trimPendingMetrics() {
  while (pendingMetrics.size > MAX_METRICS_PER_BATCH) {
    pendingMetrics.delete(pendingMetrics.keys().next().value);
  }
}

function currentRoute(pathname = window.location.pathname) {
  if (ALLOWED_ROUTES.has(pathname)) return pathname;
  if (/^\/members\/[^/]+$/.test(pathname)) return '/members/:id';
  if (/^\/welfare\/[^/]+$/.test(pathname)) return '/welfare/:id';
  if (/^\/events\/[^/]+$/.test(pathname)) return '/events/:id';
  if (/^\/departments\/[^/]+$/.test(pathname)) return '/departments/:id';
  return '/other';
}

function recordMetric(name, value, route = currentRoute()) {
  if (!Number.isFinite(value) || value < 0 || !ALLOWED_METRICS.has(name) || !ALLOWED_ROUTES.has(route)) return;
  const key = `${name}:${route}`;
  pendingMetrics.delete(key);
  pendingMetrics.set(key, { name, value: Math.round(value * 100) / 100, route });
  trimPendingMetrics();
}

function onPerformanceEntries(entries) {
  for (const entry of entries) {
    if (entry.entryType === 'paint' && entry.name === 'first-contentful-paint') {
      recordMetric('fcp', entry.startTime);
    } else if (entry.entryType === 'largest-contentful-paint') {
      recordMetric('lcp', entry.startTime);
    } else if (entry.entryType === 'layout-shift' && !entry.hadRecentInput) {
      clsValue += entry.value;
      recordMetric('cls', clsValue);
    } else if (entry.entryType === 'event' && entry.interactionId && entry.duration > 0) {
      recordMetric('interaction_delay', entry.duration);
    } else if (entry.entryType === 'resource' && entry.name.startsWith(`${window.location.origin}/api/`)) {
      const url = new URL(entry.name);
      const endpoint = url.pathname.match(/^\/api\/([a-z0-9-]+)$/i)?.[1];
      if (!endpoint || endpoint === 'performance-metrics') continue;
      const key = `${endpoint}:${Math.round(entry.startTime)}:${Math.round(entry.duration)}`;
      if (observedApiEntries.has(key)) continue;
      observedApiEntries.add(key);
      const metricKey = `api:${endpoint}`;
      const previous = pendingMetrics.get(metricKey);
      pendingMetrics.set(metricKey, {
        name: 'api',
        value: Math.round(Math.max(previous?.value || 0, entry.duration) * 100) / 100,
        endpoint,
      });
      trimPendingMetrics();
    }
  }
}

async function flushMetrics() {
  if (pendingMetrics.size === 0 || !navigator.onLine) return;
  let metrics;
  try {
    const token = localStorage.getItem('token');
    if (!token) {
      pendingMetrics.clear();
      return;
    }
    metrics = [...pendingMetrics.values()];
    pendingMetrics.clear();
    const response = await fetch(METRICS_ENDPOINT, {
      method: 'POST',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ metrics }),
    });
    if (!response.ok) {
      for (const metric of metrics) pendingMetrics.set(metric.name === 'api' ? `api:${metric.endpoint}` : `${metric.name}:${metric.route}`, metric);
      trimPendingMetrics();
      console.warn(`Performance metrics were not accepted (${response.status}).`);
    }
  } catch {
    for (const metric of metrics || []) pendingMetrics.set(
      metric.name === 'api' ? `api:${metric.endpoint}` : `${metric.name}:${metric.route}`,
      metric
    );
    trimPendingMetrics();
    console.warn('Performance metrics could not be sent.');
  }
}

function startObservers() {
  if (observersStarted || typeof PerformanceObserver === 'undefined') return;
  observersStarted = true;
  const supported = PerformanceObserver.supportedEntryTypes || [];
  const types = ['paint', 'largest-contentful-paint', 'layout-shift', 'event', 'resource'];
  for (const type of types) {
    if (!supported.includes(type)) continue;
    try {
      const observer = new PerformanceObserver((list) => onPerformanceEntries(list.getEntries()));
      observer.observe({ type, buffered: true, ...(type === 'event' ? { durationThreshold: 40 } : {}) });
    } catch {
      // Unsupported entry options vary between browsers.
    }
  }

  const navigation = performance.getEntriesByType('navigation')[0];
  if (navigation) {
    recordMetric('navigation_ttfb', Math.max(0, navigation.responseStart - navigation.requestStart));
    if (navigation.domInteractive > 0) recordMetric('dom_interactive', navigation.domInteractive);
    if (navigation.loadEventEnd > 0) recordMetric('window_load', navigation.loadEventEnd);
  }
}

export function reportRouteReady(pathname, duration) {
  const route = currentRoute(pathname);
  recordMetric('route_ready', duration, route);
}

export function registerPerformanceMonitoring() {
  if (typeof window === 'undefined' || !('performance' in window)) return () => {};
  startObservers();
  flushTimer = window.setInterval(flushMetrics, FLUSH_INTERVAL_MS);
  window.addEventListener('pagehide', flushMetrics);
  window.addEventListener('online', flushMetrics);
  return () => {
    window.clearInterval(flushTimer);
    window.removeEventListener('pagehide', flushMetrics);
    window.removeEventListener('online', flushMetrics);
    flushMetrics();
  };
}
