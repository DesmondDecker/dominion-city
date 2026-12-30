const { requireAuth } = require('./lib/auth');

const ROUTES = new Set([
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

const METRIC_LIMITS = {
  fcp: 120_000,
  lcp: 120_000,
  cls: 10,
  interaction_delay: 120_000,
  navigation_ttfb: 120_000,
  dom_interactive: 120_000,
  window_load: 120_000,
  route_ready: 120_000,
};

const API_ENDPOINTS = new Set([
  'accept-invite',
  'admin-stats',
  'attendance-registers',
  'auth-login',
  'bootstrap',
  'branch-overview',
  'branches',
  'call-center',
  'checkins',
  'church',
  'department-attendance',
  'department-duties',
  'departments',
  'event-rsvps',
  'events',
  'evangelism-contacts',
  'health',
  'members',
  'staff-invites',
  'territories',
  'territory-stats',
  'users',
  'welfare-cases',
  'welfare-disbursements',
  'welfare-requests',
  'welfare-visits',
]);

function validateMetric(metric) {
  if (!metric || typeof metric !== 'object' || Array.isArray(metric)) return null;
  if (metric.name === 'api') {
    if (
      typeof metric.endpoint !== 'string' ||
      !API_ENDPOINTS.has(metric.endpoint) ||
      !Number.isFinite(metric.value) ||
      metric.value < 0 ||
      metric.value > 120_000
    ) return null;
    return { name: 'api', endpoint: metric.endpoint, value: Math.round(metric.value * 100) / 100 };
  }

  const maximum = METRIC_LIMITS[metric.name];
  if (
    maximum === undefined ||
    !Number.isFinite(metric.value) ||
    metric.value < 0 ||
    metric.value > maximum ||
    !ROUTES.has(metric.route)
  ) return null;
  return {
    name: metric.name,
    route: metric.route,
    value: Math.round(metric.value * 100) / 100,
  };
}

const { connectDB } = require('./lib/db');
const OpsEvent = require('./models/OpsEvent');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: { Allow: 'POST' }, body: 'Method not allowed' };
  }
  try {
    await requireAuth(event);
    if ((event.body || '').length > 8_192) {
      return { statusCode: 413, body: JSON.stringify({ error: 'Metrics payload is too large' }) };
    }
    const payload = JSON.parse(event.body || '{}');
    if (!Array.isArray(payload.metrics) || payload.metrics.length < 1 || payload.metrics.length > 20) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Submit between 1 and 20 metrics' }) };
    }
    const metrics = payload.metrics.map(validateMetric);
    if (metrics.some((metric) => metric === null)) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Metrics contain an unsupported name, route, endpoint, or value' }) };
    }

    try {
      await connectDB();
      await OpsEvent.insertMany(metrics.map((m) => ({ kind: 'metric', source: m.route || m.endpoint, name: m.name, value: m.value })));
    } catch {
      console.error('Metrics could not be stored');
    }

    console.info(JSON.stringify({
      event: 'client_performance',
      recordedAt: new Date().toISOString(),
      metrics,
    }));
    return {
      statusCode: 202,
      headers: { 'Cache-Control': 'no-store' },
      body: JSON.stringify({ accepted: metrics.length }),
    };
  } catch (error) {
    if (!error.statusCode) console.error('performance-metrics error:', error);
    return {
      statusCode: error.statusCode || 500,
      body: JSON.stringify({ error: error.statusCode ? error.message : 'Something went wrong. Please try again.' }),
    };
  }
};
