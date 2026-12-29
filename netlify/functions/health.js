const { connectDB } = require('./lib/db');

exports.handler = async (event = {}) => {
  if (event.httpMethod && event.httpMethod !== 'GET') {
    return { statusCode: 405, headers: { Allow: 'GET' }, body: 'Method not allowed' };
  }
  const startedAt = Date.now();
  try {
    await connectDB();
    return {
      statusCode: 200,
      headers: { 'Cache-Control': 'no-store' },
      body: JSON.stringify({
        status: 'ok',
        checks: { database: 'ok' },
        durationMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      }),
    };
  } catch (err) {
    console.error('health check failed:', err);
    return {
      statusCode: 503,
      headers: { 'Cache-Control': 'no-store' },
      body: JSON.stringify({
        status: 'unhealthy',
        checks: { database: 'unavailable' },
        durationMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      }),
    };
  }
};
