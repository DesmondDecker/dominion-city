import { describe, test, expect, beforeEach, vi } from 'vitest';
import { activateSession, clearLocalSession, getDB, queueWrite, syncOutbox, getOutboxStatus, retryFailedOutbox, listFailedWrites, discardFailedWrite, replaceCached, DB_NAME } from '../db';
import { loadCallCenterQueue, recordCallInteraction, scheduleMemberFollowUp } from '../callCenter';
import { loadAttendanceRegistersForDay } from '../attendanceRegisters';
import { loadMembers } from '../members';
import { loadBranches } from '../branches';
import { loadTerritories } from '../territories';

async function resetDB() {
  try {
    const db = await getDB();
    await db.clear('outbox');
    await db.clear('members');
    db.close();
  } catch {}
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  await resetDB();
  localStorage.removeItem('activeSessionIdentity');
  localStorage.setItem('token', 'fake-test-token');
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  vi.restoreAllMocks();
});

describe('offline sync engine', () => {
  test('changing accounts clears cached records and the outbox', async () => {
    const db = await getDB();
    await db.put('members', { _id: 'private-member', firstName: 'Private' });
    await db.add('outbox', {
      method: 'POST',
      url: '/api/members',
      body: { firstName: 'Old account' },
      createdAt: Date.now(),
      synced: false,
      failed: false,
      sessionId: 'old-user',
    });

    const oldToken = `header.${btoa(JSON.stringify({ userId: 'old-user' }))}.signature`;
    const newToken = `header.${btoa(JSON.stringify({ userId: 'new-user' }))}.signature`;
    await activateSession(oldToken);
    await activateSession(newToken);

    expect(await db.getAll('members')).toEqual([]);
    // unsynced work is preserved for its author
    expect((await db.getAll('outbox')).every((i) => i.sessionId && !i.synced)).toBe(true);
  });

  test('the first identified login clears legacy unscoped cached data', async () => {
    const db = await getDB();
    await db.put('members', { _id: 'legacy-member', firstName: 'Legacy' });
    await db.add('outbox', {
      method: 'PATCH',
      url: '/api/members?id=legacy-member',
      body: { firstName: 'Legacy edit' },
      createdAt: Date.now(),
      synced: false,
      failed: false,
    });

    const token = `header.${btoa(JSON.stringify({ userId: 'first-user' }))}.signature`;
    await activateSession(token);

    expect(await db.getAll('members')).toEqual([]);
    expect(await db.getAll('outbox')).toEqual([]);
  });

  test('cached territories are available before the online refresh completes', async () => {
    const db = await getDB();
    await db.put('territories', { _id: 'cached-territory', name: 'Cached territory' });
    let resolveFetch;
    global.fetch = vi.fn(() => new Promise((resolve) => {
      resolveFetch = resolve;
    }));
    const onCached = vi.fn();

    const loadPromise = loadTerritories({ onCached });
    await vi.waitFor(() => {
      expect(onCached).toHaveBeenCalledWith([{ _id: 'cached-territory', name: 'Cached territory' }]);
    });
    expect(global.fetch).toHaveBeenCalledOnce();

    resolveFetch({ ok: true, json: async () => [{ _id: 'fresh-territory', name: 'Fresh territory' }] });
    await expect(loadPromise).resolves.toEqual([{ _id: 'fresh-territory', name: 'Fresh territory' }]);
    expect((await db.get('territories', 'fresh-territory')).name).toBe('Fresh territory');
  });

  test('cached branches are shown before the online refresh completes', async () => {
    const db = await getDB();
    await db.put('branches', { _id: 'cached-branch', name: 'Cached branch' });
    let resolveFetch;
    global.fetch = vi.fn(() => new Promise((resolve) => {
      resolveFetch = resolve;
    }));
    const onCached = vi.fn();

    const loadPromise = loadBranches({ onCached });
    await vi.waitFor(() => {
      expect(onCached).toHaveBeenCalledWith([{ _id: 'cached-branch', name: 'Cached branch' }]);
    });
    expect(global.fetch).toHaveBeenCalledOnce();

    resolveFetch({
      ok: true,
      json: async () => [{ _id: 'fresh-branch', name: 'Fresh branch' }],
    });
    await expect(loadPromise).resolves.toEqual([{ _id: 'fresh-branch', name: 'Fresh branch' }]);
    expect((await db.get('branches', 'fresh-branch')).name).toBe('Fresh branch');
  });

  test('a cached branch roster renders before its online refresh completes', async () => {
    const db = await getDB();
    await db.put('members', {
      _id: 'cached-member',
      branch: 'cached-branch',
      firstName: 'Cached',
      lastName: 'Member',
      status: 'member',
    });
    let resolveFetch;
    global.fetch = vi.fn(() => new Promise((resolve) => {
      resolveFetch = resolve;
    }));

    await expect(loadMembers({ branchId: 'cached-branch' })).resolves.toMatchObject([
      { _id: 'cached-member', firstName: 'Cached' },
    ]);
    expect(global.fetch).toHaveBeenCalledOnce();

    resolveFetch({
      ok: true,
      json: async () => [{
        _id: 'cached-member',
        branch: 'cached-branch',
        firstName: 'Updated',
        lastName: 'Member',
        status: 'member',
      }],
    });
    await vi.waitFor(async () => {
      expect((await db.get('members', 'cached-member')).firstName).toBe('Updated');
    });
  });

  test('today’s attendance summaries are limited to the requested branch and date offline', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    const db = await getDB();
    await db.put('attendanceRegisters', {
      _id: 'register-today',
      branch: 'branch-today',
      serviceDate: '2026-12-01',
      serviceName: 'Sunday Service',
      serviceTime: '09:00',
      status: 'draft',
      attendance: [],
    });
    await db.put('attendanceRegisters', {
      _id: 'register-other-branch',
      branch: 'branch-other',
      serviceDate: '2026-12-01',
    });
    await db.put('attendanceRegisters', {
      _id: 'register-other-date',
      branch: 'branch-today',
      serviceDate: '2026-11-30',
    });

    await expect(loadAttendanceRegistersForDay('branch-today', '2026-12-01')).resolves.toMatchObject([
      { _id: 'register-today', serviceName: 'Sunday Service' },
    ]);
  });

  test('retryFailedOutbox retries failed writes and updates their status', async () => {
    const db = await getDB();
    const id = await db.add('outbox', {
      method: 'POST',
      url: '/api/test-retry',
      body: { value: 'retry' },
      createdAt: Date.now(),
      synced: false,
      failed: true,
    });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    });

    await expect(retryFailedOutbox()).resolves.toEqual({ pending: 0, failed: 0 });
    expect(await db.get('outbox', id)).toMatchObject({ synced: true, failed: false });
    expect(global.fetch).toHaveBeenCalledOnce();
  });

  test('retryFailedOutbox keeps a write marked failed when the server rejects it again', async () => {
    const db = await getDB();
    const id = await db.add('outbox', {
      method: 'POST',
      url: '/api/test-retry',
      body: { value: 'invalid' },
      createdAt: Date.now(),
      synced: false,
      failed: true,
    });
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
    });

    await expect(retryFailedOutbox()).resolves.toEqual({ pending: 0, failed: 1 });
    expect(await db.get('outbox', id)).toMatchObject({ synced: false, failed: true });
  });

  test('offline call center lists at-risk members and keeps call records queued locally', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    const payload = btoa(JSON.stringify({
      role: 'branch_admin',
      branches: ['branch-call-center-test'],
    }));
    localStorage.setItem('token', `header.${payload}.signature`);
    const db = await getDB();
    await db.put('branches', {
      _id: 'branch-call-center-test',
      atRiskWeeksThreshold: 4,
    });
    await db.put('members', {
      _id: 'member-call-center-test',
      branch: 'branch-call-center-test',
      firstName: 'Grace',
      lastName: 'Test',
      phone: '+23270000000',
      status: 'at-risk',
    });
    await db.put('members', {
      _id: 'member-long-absence-test',
      branch: 'branch-call-center-test',
      firstName: 'Absent',
      lastName: 'Test',
      status: 'member',
      lastAttendedAt: new Date(Date.now() - 6 * 7 * 24 * 60 * 60 * 1000).toISOString(),
    });
    await db.put('members', {
      _id: 'member-out-of-scope',
      branch: 'another-branch',
      firstName: 'Private',
      lastName: 'Member',
      status: 'at-risk',
    });

    const queue = await loadCallCenterQueue({ branchId: 'branch-call-center-test' });
    expect(queue.tasks).toHaveLength(2);
    const memberTask = queue.tasks.find((task) => task.sourceId === 'member-call-center-test');
    expect(memberTask.reason).toBe('Pastoral check-in');

    const updated = await recordCallInteraction(memberTask, {
      outcome: 'follow_up',
      notes: 'Try again next week.',
      nextFollowUpAt: '2026-12-07',
    });
    expect(updated.interactions).toHaveLength(1);
    expect((await db.get('callCenterTasks', updated.sourceKey)).status).toBe('open');
    expect((await db.getAll('outbox')).some((entry) => entry.url === '/api/call-center')).toBe(true);
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  test('a scheduled member follow-up appears locally and is queued for sync', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    const db = await getDB();
    const member = {
      _id: 'member-scheduled-test',
      branch: 'branch-call-center-test',
      firstName: 'Grace',
      lastName: 'Test',
      phone: '+23270000000',
      status: 'visitor',
    };
    const scheduled = await scheduleMemberFollowUp(member, {
      reason: 'Welcome call',
      dueAt: '2026-12-10',
    });

    expect(scheduled).toMatchObject({
      sourceKey: 'member:member-scheduled-test',
      reason: 'Welcome call',
      dueAt: '2026-12-10',
      status: 'open',
    });
    expect((await db.get('callCenterTasks', scheduled.sourceKey)).name).toBe('Grace Test');
    expect((await db.getAll('outbox')).some((entry) => entry.body?.action === 'schedule')).toBe(true);
  });

  test('a record created offline shows up instantly under its temp id', async () => {
    const db = await getDB();
    const tempId = 'local-abc';
    await db.put('members', { _id: tempId, firstName: 'Test', pendingSync: true });

    const local = await db.get('members', tempId);
    expect(local.firstName).toBe('Test');
  });

  test('once the queued write syncs, the temp record is replaced with the real server record', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ _id: 'real-server-id', firstName: 'Test' }),
    });

    const db = await getDB();
    const tempId = 'local-abc';
    await db.put('members', { _id: tempId, firstName: 'Test', pendingSync: true });

    await queueWrite({
      method: 'POST',
      url: '/api/members',
      body: { firstName: 'Test' },
      localStore: 'members',
      tempId,
    });
    await syncOutbox();

    const stillTemp = await db.get('members', tempId);
    const real = await db.get('members', 'real-server-id');
    expect(stillTemp).toBeUndefined();
    expect(real.firstName).toBe('Test');
  });

  test('regression: two overlapping syncOutbox calls never double-submit the same item', async () => {
    let callCount = 0;
    global.fetch = vi.fn().mockImplementation(() => {
      callCount += 1;
      return new Promise((resolve) =>
        setTimeout(() => resolve({ ok: true, json: async () => ({ _id: 'x' }) }), 20)
      );
    });

    await queueWrite({ method: 'POST', url: '/api/branches', body: { name: 'Test Branch' } });

    await Promise.all([syncOutbox(), syncOutbox()]);

    expect(callCount).toBe(1);
  });

  test('a 4xx response marks the item failed, not synced', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 400 });

    await queueWrite({ method: 'POST', url: '/api/members', body: {} });
    await syncOutbox();

    const status = await getOutboxStatus();
    expect(status.failed).toBe(1);
    expect(status.pending).toBe(0);
  });

  test('regression: a failed item is never retried on a later sync — previously this looped forever', async () => {
    let callCount = 0;
    global.fetch = vi.fn().mockImplementation(() => {
      callCount += 1;
      return Promise.resolve({ ok: false, status: 400 });
    });

    await queueWrite({ method: 'POST', url: '/api/members', body: {} });
    await syncOutbox();
    expect(callCount).toBe(1);

    await syncOutbox();
    await syncOutbox();
    expect(callCount).toBe(1);
  });

  test('a 5xx response leaves the item queued for a genuine retry (not marked failed)', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500 });

    await queueWrite({ method: 'POST', url: '/api/members', body: {} });
    await syncOutbox();

    const status = await getOutboxStatus();
    expect(status.pending).toBe(1);
    expect(status.failed).toBe(0);
  });
});

test.each([401, 408, 429])('HTTP %i leaves a queued write pending, and logout keeps it', async (status) => {
  const token = `x.${btoa(JSON.stringify({ userId: 'u1' }))}.x`;
  localStorage.setItem('token', token);
  const db = await getDB();
  await db.clear('outbox');
  global.fetch = vi.fn(async () => ({ ok: false, status }));
  await queueWrite({ method: 'POST', url: '/api/checkins', body: {} });
  await syncOutbox();
  await clearLocalSession();
  expect(await getOutboxStatus()).toEqual({ pending: 1, failed: 0 });
});

test('a rejected write keeps its reason and can be discarded', async () => {
  localStorage.setItem('token', `x.${btoa(JSON.stringify({ userId: 'u2' }))}.x`);
  (await getDB()).clear('outbox');
  global.fetch = vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: 'Phone is invalid' }) }));
  await queueWrite({ method: 'POST', url: '/api/members', body: {} });
  await syncOutbox();
  const [item] = await listFailedWrites();
  expect(item.error).toBe('Phone is invalid');
  await discardFailedWrite(item.id);
  expect(await listFailedWrites()).toEqual([]);
});

test('a server refresh removes deleted records but keeps unsynced edits', async () => {
  const db = await getDB();
  await db.clear('outbox');
  await db.clear('members');
  await db.put('members', { _id: 'gone' });
  await db.put('members', { _id: 'edited', firstName: 'New' });
  await db.add('outbox', { url: '/api/members?id=edited', synced: false });
  await replaceCached('members', [{ _id: 'edited', firstName: 'Old' }]);
  expect(await db.getAll('members')).toEqual([{ _id: 'edited', firstName: 'New' }]);
});
