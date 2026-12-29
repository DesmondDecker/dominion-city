const mongoose = require('mongoose');
const { makeToken, makeEvent } = require('./helpers');
const { handler } = require('../performance-metrics');

describe('performance-metrics.js', () => {
  const token = makeToken({
    userId: new mongoose.Types.ObjectId(),
    role: 'branch_admin',
  });

  test('accepts a bounded, privacy-safe metric batch', async () => {
    const log = jest.spyOn(console, 'info').mockImplementation(() => {});
    const response = await handler(makeEvent({
      method: 'POST',
      token,
      body: {
        metrics: [
          { name: 'lcp', value: 1430.287, route: '/checkin' },
          { name: 'api', endpoint: 'attendance-registers', value: 245 },
        ],
      },
    }));

    expect(response.statusCode).toBe(202);
    expect(JSON.parse(response.body)).toEqual({ accepted: 2 });
    const logged = JSON.parse(log.mock.calls[0][0]);
    expect(logged.metrics).toEqual([
      { name: 'lcp', route: '/checkin', value: 1430.29 },
      { name: 'api', endpoint: 'attendance-registers', value: 245 },
    ]);
    expect(JSON.stringify(logged)).not.toContain('person@example.com');
    log.mockRestore();
  });

  test('requires authentication and rejects routes or API endpoints that could contain identifiers', async () => {
    const unauthorized = await handler(makeEvent({
      method: 'POST',
      body: { metrics: [{ name: 'lcp', value: 1000, route: '/checkin' }] },
    }));
    const invalid = await handler(makeEvent({
      method: 'POST',
      token,
      body: { metrics: [{ name: 'lcp', value: 1000, route: '/members/person@example.com' }] },
    }));
    const invalidEndpoint = await handler(makeEvent({
      method: 'POST',
      token,
      body: { metrics: [{ name: 'api', value: 100, endpoint: 'members/person@example.com' }] },
    }));

    expect(unauthorized.statusCode).toBe(401);
    expect(invalid.statusCode).toBe(400);
    expect(invalidEndpoint.statusCode).toBe(400);
  });

  test('rejects unsupported methods and oversized metric batches', async () => {
    const wrongMethod = await handler(makeEvent({ method: 'GET', token }));
    const tooMany = await handler(makeEvent({
      method: 'POST',
      token,
      body: { metrics: Array.from({ length: 21 }, () => ({ name: 'fcp', value: 1, route: '/' })) },
    }));

    expect(wrongMethod.statusCode).toBe(405);
    expect(tooMany.statusCode).toBe(400);
  });
});
