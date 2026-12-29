const { handler } = require('../health');

describe('health.js', () => {
  test('returns dependency status and duration after a successful database check', async () => {
    const response = await handler({ httpMethod: 'GET' });
    const body = JSON.parse(response.body);

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      status: 'ok',
      checks: { database: 'ok' },
    });
    expect(body.durationMs).toEqual(expect.any(Number));
    expect(body.timestamp).toBeTruthy();
    expect(response.headers['Cache-Control']).toBe('no-store');
  });

  test('rejects methods other than GET', async () => {
    const response = await handler({ httpMethod: 'POST' });
    expect(response.statusCode).toBe(405);
    expect(response.headers.Allow).toBe('GET');
  });
});
