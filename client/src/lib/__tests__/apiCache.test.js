import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { clearApiResponseCache, installApiResponseCache } from '../apiCache';

describe('authenticated API response cache', () => {
  let restoreCache;
  let originalFetch;

  beforeEach(() => {
    restoreCache?.();
    clearApiResponseCache();
    vi.useRealTimers();
    originalFetch = window.fetch;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('reuses successful GET responses for the same URL and authorization scope', async () => {
    const fetchMock = vi.fn().mockImplementation(() => new Response(JSON.stringify([{ id: 1 }]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    window.fetch = fetchMock;
    restoreCache = installApiResponseCache();

    const first = await fetch('/api/members?branchId=one', {
      headers: { Authorization: 'Bearer branch-one' },
    });
    const second = await fetch('/api/members?branchId=one', {
      headers: { Authorization: 'Bearer branch-one' },
    });
    const otherScope = await fetch('/api/members?branchId=one', {
      headers: { Authorization: 'Bearer branch-two' },
    });

    expect(await first.json()).toEqual([{ id: 1 }]);
    expect(await second.json()).toEqual([{ id: 1 }]);
    expect(await otherScope.json()).toEqual([{ id: 1 }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('treats a trailing empty query string as the same API URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('[]', { status: 200 }));
    window.fetch = fetchMock;
    restoreCache = installApiResponseCache();

    await fetch('/api/branches', { headers: { Authorization: 'Bearer test' } });
    await fetch('/api/branches?', { headers: { Authorization: 'Bearer test' } });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('does not cache mutations or endpoints configured as no-store', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    window.fetch = fetchMock;
    restoreCache = installApiResponseCache();

    await fetch('/api/members', { headers: { Authorization: 'Bearer test' } });
    await fetch('/api/members', { headers: { Authorization: 'Bearer test' } });
    await fetch('/api/members', {
      method: 'POST',
      headers: { Authorization: 'Bearer test' },
      body: '{}',
    });
    await fetch('/api/members', { headers: { Authorization: 'Bearer test' } });
    await fetch('/api/performance-metrics', { headers: { Authorization: 'Bearer test' } });
    await fetch('/api/performance-metrics', { headers: { Authorization: 'Bearer test' } });

    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  test('does not retain visitor contact details in the in-memory API cache', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('[]', { status: 200 }));
    window.fetch = fetchMock;
    restoreCache = installApiResponseCache();

    await fetch('/api/visitor-registrations?status=pending', {
      headers: { Authorization: 'Bearer test' },
    });
    await fetch('/api/visitor-registrations?status=pending', {
      headers: { Authorization: 'Bearer test' },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('performance telemetry does not invalidate cached application reads', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"version":1}', { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    window.fetch = fetchMock;
    restoreCache = installApiResponseCache();

    const first = await fetch('/api/branches');
    await fetch('/api/performance-metrics', { method: 'POST', body: '{}' });
    const second = await fetch('/api/branches');

    expect(await first.json()).toEqual({ version: 1 });
    expect(await second.json()).toEqual({ version: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('does not cache failed or server-declared no-store responses', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValue(new Response('{}', {
        status: 200,
        headers: { 'Cache-Control': 'private, no-store' },
      }));
    window.fetch = fetchMock;
    restoreCache = installApiResponseCache();

    await fetch('/api/members', { headers: { Authorization: 'Bearer test' } });
    await fetch('/api/members', { headers: { Authorization: 'Bearer test' } });
    await fetch('/api/members', { headers: { Authorization: 'Bearer test' } });

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('serves expired cached data immediately while refreshing in the background', async () => {
    vi.useFakeTimers();
    let resolveRefresh;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"version":1}', { status: 200 }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveRefresh = resolve;
      }));
    window.fetch = fetchMock;
    restoreCache = installApiResponseCache();

    const first = await fetch('/api/branches');
    expect(await first.json()).toEqual({ version: 1 });
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);

    const stale = await fetch('/api/branches');
    expect(await stale.json()).toEqual({ version: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    resolveRefresh(new Response('{"version":2}', { status: 200 }));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const refreshed = await fetch('/api/branches');
    expect(await refreshed.json()).toEqual({ version: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
