import { openDB } from 'idb';

// Local-first storage. Every module (members, check-ins, giving, events...)
// reads from and writes to this local DB first, so the UI works instantly
// and fully offline. The "outbox" store queues writes that haven't
// reached the server yet; sync() flushes it when back online.

export const DB_NAME = 'dominion-city-local';
const DB_VERSION = 10;
const CACHE_STORE_NAMES = [
  'branches', 'departments', 'members', 'events', 'welfareCases', 'users',
  'territories', 'eventRsvps', 'departmentDuties', 'attendanceRegisters',
  'callCenterTasks', 'checkins', 'givingEntries', 'welfareDisbursements',
  'welfareVisits', 'departmentAttendance', 'evangelismContacts',
];

export function getSessionIdentity(token) {
  if (!token) return null;
  try {
    const payload = token.split('.')[1];
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = JSON.parse(atob(normalized));
    return String(decoded.userId || '');
  } catch {
    return null;
  }
}

// Unsynced writes survive logout and user switches. Each is tagged with its
// author and only ever sent under that author's token.
async function clearCaches(db) {
  const tx = db.transaction([...CACHE_STORE_NAMES, 'outbox'], 'readwrite');
  for (const name of CACHE_STORE_NAMES) await tx.objectStore(name).clear();
  const outbox = tx.objectStore('outbox');
  for (const item of await outbox.getAll()) {
    if (item.synced || !item.sessionId) await outbox.delete(item.id);
  }
  await tx.done;
  await globalThis.caches?.delete('api-get-cache');
}

export async function activateSession(token) {
  const identity = getSessionIdentity(token);
  if (!identity) throw new Error('Cannot activate an invalid session');
  const previousIdentity = localStorage.getItem('activeSessionIdentity');
  if (!previousIdentity || previousIdentity !== identity) {
    const db = await getDB();
    await clearCaches(db);
  }
  localStorage.setItem('activeSessionIdentity', identity);
}

export async function clearLocalSession() {
  const db = await getDB();
  await clearCaches(db);
  localStorage.removeItem('activeSessionIdentity');
}

function ensureStore(db, name, options) {
  if (!db.objectStoreNames.contains(name)) {
    return db.createObjectStore(name, options);
  }
  return null;
}

export async function getDB() {
  return openDB(DB_NAME, DB_VERSION, {
    upgrade(db) {
      // Cached server data, keyed by _id, for offline reads
      ensureStore(db, 'branches', { keyPath: '_id' });
      ensureStore(db, 'departments', { keyPath: '_id' });
      ensureStore(db, 'members', { keyPath: '_id' });
      ensureStore(db, 'events', { keyPath: '_id' });
      ensureStore(db, 'welfareCases', { keyPath: '_id' });
      ensureStore(db, 'users', { keyPath: '_id' });
      ensureStore(db, 'territories', { keyPath: '_id' });
      ensureStore(db, 'eventRsvps', { keyPath: '_id' });
      ensureStore(db, 'departmentDuties', { keyPath: '_id' });
      ensureStore(db, 'attendanceRegisters', { keyPath: '_id' });
      ensureStore(db, 'callCenterTasks', { keyPath: 'sourceKey' });

      // Append-only local logs — written locally immediately, synced
      // opportunistically, never overwritten.
      ensureStore(db, 'checkins', { keyPath: 'clientEventId' });
      ensureStore(db, 'givingEntries', { keyPath: 'clientEventId' });
      ensureStore(db, 'welfareDisbursements', { keyPath: 'clientEventId' });
      ensureStore(db, 'welfareVisits', { keyPath: 'clientEventId' });
      ensureStore(db, 'departmentAttendance', { keyPath: 'clientEventId' });
      ensureStore(db, 'evangelismContacts', { keyPath: 'clientEventId' });

      // Outbox: every pending write (of any kind) waiting to sync.
      // { id, method, url, body, createdAt, synced }
      if (!db.objectStoreNames.contains('outbox')) {
        const outbox = db.createObjectStore('outbox', {
          keyPath: 'id',
          autoIncrement: true,
        });
        outbox.createIndex('synced', 'synced');
      }
    },
  });
}

// Queue a write locally and attempt to sync immediately if online.
// Always returns instantly — the UI never waits on the network.
//
// Optional reconciliation params (used for offline-created records,
// e.g. a member added with no connection): pass `localStore` + `tempId`
// and, once the create syncs successfully, the temp record is replaced
// in that store with the server's real record (real _id and all).
export async function queueWrite({ method, url, body, localStore, tempId }) {
  const db = await getDB();
  const token = localStorage.getItem('token') || '';
  const sessionId = getSessionIdentity(token);
  const entry = {
    method,
    url,
    body,
    sessionId,
    createdAt: Date.now(),
    synced: false,
    failed: false,
    localStore: localStore || null,
    tempId: tempId || null,
  };
  const id = await db.add('outbox', entry);

  window.dispatchEvent(new CustomEvent('dominion:write-queued'));

  if (navigator.onLine) {
    // fire and forget — don't block the caller
    syncOutbox().catch(() => {});
  }
  return { id, ...entry };
}

// Flush all pending outbox entries to the server, in order.
// Safe to call repeatedly (e.g. on a 'online' event listener) —
// already-synced entries are skipped. Guarded by a lock so two
// overlapping calls (e.g. queueWrite's fire-and-forget sync racing the
// 'online' event listener) can't both read the same pending item and
// submit it twice — non-idempotent endpoints (members, branches) have
// no other protection against that.
let syncInFlight = null;

export async function syncOutbox() {
  if (syncInFlight) return syncInFlight;
  syncInFlight = runSync().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

async function runSync() {
  const db = await getDB();
  const all = await db.getAll('outbox');
  const pending = all.filter((item) => !item.synced);
  const currentSessionId = getSessionIdentity(localStorage.getItem('token') || '');

  for (const item of pending) {
    if (item.failed) continue; // already determined this won't succeed on retry
    if (item.sessionId && item.sessionId !== currentSessionId) continue;

    try {
      const res = await fetch(item.url, {
        method: item.method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('token') || ''}`,
        },
        body: item.body ? JSON.stringify(item.body) : undefined,
      });

      if (res.ok) {
        item.synced = true;
        item.failed = false;
        await db.put('outbox', item);

        // Reconcile a temp local record with the server's real one.
        if (item.localStore && item.tempId) {
          try {
            const serverRecord = await res.json();
            const tx = db.transaction(item.localStore, 'readwrite');
            await tx.store.delete(item.tempId);
            if (serverRecord && serverRecord._id) {
              await tx.store.put(serverRecord);
            }
            await tx.done;
            // Later queued writes may still point at the temporary ID.
            if (serverRecord?._id) {
              for (const other of pending) {
                const text = JSON.stringify([other.url, other.body ?? null]);
                if (other === item || !text.includes(item.tempId)) continue;
                const [url, body] = JSON.parse(text.replaceAll(item.tempId, serverRecord._id));
                Object.assign(other, { url, body: other.body ? body : other.body });
                await db.put('outbox', other);
              }
            }
          } catch {
            // response wasn't JSON or reconciliation failed — the outbox
            // write still succeeded server-side, just leave the temp
            // record as-is rather than lose data.
          }
        }
      } else if (res.status === 401) {
        break; // expired session: keep everything pending until sign-in
      } else if (![408, 429].includes(res.status) && res.status >= 400 && res.status < 500) {
        // Won't succeed on retry (bad request, forbidden, etc.) —
        // mark failed so the UI can surface it instead of retrying forever.
        item.failed = true;
        item.status = res.status;
        item.error = (await res.json?.().catch(() => null))?.error || '';
        await db.put('outbox', item);
      }
      // 5xx / network hiccup: leave queued, untouched, retry next pass
    } catch {
      // offline again mid-sync — stop, will resume later
      break;
    }
  }
}

// For a "N items pending / failed" indicator in the UI.
export async function getOutboxStatus() {
  const db = await getDB();
  const me = getSessionIdentity(localStorage.getItem('token') || '');
  const all = (await db.getAll('outbox')).filter((i) => !i.sessionId || i.sessionId === me);
  const pending = all.filter((i) => !i.synced && !i.failed).length;
  const failed = all.filter((i) => i.failed).length;
  return { pending, failed };
}

export async function retryFailedOutbox() {
  const db = await getDB();
  const all = await db.getAll('outbox');
  const failed = all.filter((item) => !item.synced && item.failed);
  for (const item of failed) {
    item.failed = false;
    await db.put('outbox', item);
  }
  await syncOutbox();
  return getOutboxStatus();
}

// Call once at app startup to auto-sync whenever connectivity returns.
export function registerSyncOnReconnect() {
  window.addEventListener('online', () => {
    syncOutbox().catch(() => {});
  });
}

export async function listFailedWrites() {
  const me = getSessionIdentity(localStorage.getItem('token') || '');
  const all = await (await getDB()).getAll('outbox');
  return all.filter((i) => i.failed && (!i.sessionId || i.sessionId === me));
}

// Explicit, user-confirmed removal of a write the server rejected.
export async function discardFailedWrite(id) {
  const db = await getDB();
  const item = await db.get('outbox', id);
  if (!item?.failed) return;
  if (item.localStore && item.tempId) await db.delete(item.localStore, item.tempId);
  await db.delete('outbox', id);
}

// Mirror a server list into the cache: drop records the server no longer has,
// but never overwrite or remove work that has not synced yet.
export async function replaceCached(storeName, fresh, inScope = () => true) {
  const db = await getDB();
  const unsynced = (await db.getAll('outbox')).filter((i) => !i.synced);
  const pending = new Set(unsynced.flatMap((i) => [i.tempId, i.url.match(/[?&]id=([^&]+)/)?.[1]]).filter(Boolean));
  const freshIds = new Set(fresh.map((r) => String(r._id)));
  const tx = db.transaction(storeName, 'readwrite');
  const cached = new Map((await tx.store.getAll()).map((r) => [String(r._id), r]));
  for (const [id, record] of cached) {
    if (inScope(record) && !freshIds.has(id) && !pending.has(id)) await tx.store.delete(record._id);
  }
  const result = [];
  for (const record of fresh) {
    const id = String(record._id);
    if (!pending.has(id)) {
      await tx.store.put(record);
      result.push(record);
    } else if (cached.has(id)) result.push(cached.get(id));
  }
  for (const [id, record] of cached) {
    if (pending.has(id) && !freshIds.has(id) && inScope(record)) result.push(record);
  }
  await tx.done;
  return result;
}
