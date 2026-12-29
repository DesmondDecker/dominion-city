import { getDB, queueWrite } from './db';

function isSameRegister(register, identity) {
  const savedDate = register.serviceDate instanceof Date
    ? register.serviceDate.toISOString().slice(0, 10)
    : String(register.serviceDate || '').slice(0, 10);
  return (
    register.branch === identity.branchId &&
    register.serviceName === identity.serviceName &&
    savedDate === identity.serviceDate &&
    register.serviceTime === identity.serviceTime
  );
}

function registerQuery(identity) {
  const params = new URLSearchParams({
    branchId: identity.branchId,
    serviceName: identity.serviceName,
    serviceDate: identity.serviceDate,
    serviceTime: identity.serviceTime,
  });
  return params.toString();
}

export async function loadAttendanceRegister(identity) {
  const db = await getDB();
  const localRecords = await db.getAll('attendanceRegisters');
  const local = localRecords.find((item) => isSameRegister(item, identity)) || null;

  if (!navigator.onLine) return local;

  refreshAttendanceRegister(identity, db).catch(() => {});
  return local;
}

async function refreshAttendanceRegister(identity, db) {
  const response = await fetch(`/api/attendance-registers?${registerQuery(identity)}`, {
    headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` },
  });
  if (!response.ok) throw new Error(`Could not load attendance register (${response.status})`);
  const fresh = await response.json();
  if (!fresh) return;
  await db.put('attendanceRegisters', { ...fresh, serviceDate: identity.serviceDate });
  window.dispatchEvent(new CustomEvent('dominion:attendance-refreshed', {
    detail: { identity, register: { ...fresh, serviceDate: identity.serviceDate } },
  }));
}

export async function loadAttendanceRegistersForDay(branchId, serviceDate) {
  const db = await getDB();
  const localRecords = await db.getAll('attendanceRegisters');
  const local = localRecords.filter((register) =>
    String(register.branch) === String(branchId) &&
    (register.serviceDate instanceof Date
      ? register.serviceDate.toISOString().slice(0, 10)
      : String(register.serviceDate || '').slice(0, 10)) === serviceDate
  );
  if (!navigator.onLine) return local;
  refreshAttendanceRegistersForDay(branchId, serviceDate, db, local).catch(() => {});
  return local;
}

async function refreshAttendanceRegistersForDay(branchId, serviceDate, db, local) {
  const params = new URLSearchParams({ branchId, serviceDate, list: 'day' });
  const response = await fetch(`/api/attendance-registers?${params.toString()}`, {
    headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` },
  });
  if (!response.ok) throw new Error(`Could not load today’s service registers (${response.status})`);
  const fresh = await response.json();
  if (!Array.isArray(fresh)) throw new Error('The server returned an invalid attendance register list.');
  const localPending = local.filter((register) => register.pendingSync);
  const remoteIds = new Set(fresh.map((register) => String(register._id)));
  const tx = db.transaction('attendanceRegisters', 'readwrite');
  for (const register of fresh) {
    const pending = localPending.find((item) => String(item._id) === String(register._id));
    if (!pending || new Date(register.updatedAt) >= new Date(pending.updatedAt)) {
      await tx.store.put({ ...register, serviceDate });
    }
  }
  await tx.done;
  const refreshed = [
    ...fresh.map((register) => {
      const pending = localPending.find((item) => String(item._id) === String(register._id));
      return pending && new Date(pending.updatedAt) > new Date(register.updatedAt) ? pending : { ...register, serviceDate };
    }),
    ...localPending.filter((register) => !remoteIds.has(String(register._id))),
  ];
  window.dispatchEvent(new CustomEvent('dominion:attendance-day-refreshed', {
    detail: { branchId, serviceDate, registers: refreshed },
  }));
}

export async function saveAttendanceRegister({ identity, status, attendance }) {
  const db = await getDB();
  const localRecords = await db.getAll('attendanceRegisters');
  const existing = localRecords.find((item) => isSameRegister(item, identity));
  const localId = existing?._id || `local-register-${crypto.randomUUID()}`;
  const localRegister = {
    ...(existing || {}),
    _id: localId,
    branch: identity.branchId,
    serviceName: identity.serviceName,
    serviceDate: identity.serviceDate,
    serviceTime: identity.serviceTime,
    status,
    attendance,
    finalizedAt: status === 'finalized' ? existing?.finalizedAt || new Date().toISOString() : null,
    updatedAt: new Date().toISOString(),
    pendingSync: true,
  };
  await db.put('attendanceRegisters', localRegister);

  const payload = {
    branch: identity.branchId,
    serviceName: identity.serviceName,
    serviceDate: identity.serviceDate,
    serviceTime: identity.serviceTime,
    status,
    attendance,
  };
  if (navigator.onLine) {
    let response;
    try {
      response = await fetch('/api/attendance-registers', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('token') || ''}`,
        },
        body: JSON.stringify(payload),
      });
    } catch {
      await queueWrite({
        method: 'PUT',
        url: '/api/attendance-registers',
        body: payload,
        localStore: 'attendanceRegisters',
        tempId: localId,
      });
      return localRegister;
    }

    if (!response.ok) {
      let message = `Could not save attendance (${response.status})`;
      try {
        const body = await response.json();
        if (body.error) message = body.error;
      } catch {
        // Keep the status-based message when the server response isn't JSON.
      }
      throw new Error(message);
    }

    const saved = { ...(await response.json()), serviceDate: identity.serviceDate };
    await db.delete('attendanceRegisters', localId);
    await db.put('attendanceRegisters', saved);
    return saved;
  }

  await queueWrite({
    method: 'PUT',
    url: '/api/attendance-registers',
    body: payload,
    localStore: 'attendanceRegisters',
    tempId: localId,
  });

  return localRegister;
}
