import { getDB, queueWrite } from './db';
import { getCurrentUser } from './session';

const CONTACT_OUTCOMES = new Set(['no_answer', 'reached', 'voicemail', 'follow_up', 'resolved', 'wrong_number']);

function summarize(tasks) {
  return {
    open: tasks.filter((task) => task.status === 'open').length,
    completed: tasks.filter((task) => task.status === 'completed').length,
    members: tasks.filter((task) => task.status === 'open' && task.sourceType === 'member').length,
    evangelism: tasks.filter((task) => task.status === 'open' && task.sourceType === 'evangelism_contact').length,
  };
}

function buildLocalQueue({ branchId, members, departments, contacts, savedTasks, branches, allowedBranches }) {
  const taskMap = new Map(savedTasks.map((task) => [task.sourceKey, task]));
  const departmentMap = new Map(departments.map((department) => [String(department._id), department]));
  const branchMap = new Map(branches.map((branch) => [String(branch._id), branch]));
  const queue = new Map();

  for (const member of members) {
    if (branchId && String(member.branch) !== String(branchId)) continue;
    if (allowedBranches && !allowedBranches.has(String(member.branch))) continue;
    const branch = branchMap.get(String(member.branch));
    const threshold = branch?.atRiskWeeksThreshold || 4;
    const cutoff = Date.now() - threshold * 7 * 24 * 60 * 60 * 1000;
    const attendanceIsAtRisk = member.status === 'member' &&
      (!member.lastAttendedAt || new Date(member.lastAttendedAt).getTime() < cutoff);
    if (!['visitor', 'at-risk'].includes(member.status) && !attendanceIsAtRisk) continue;
    if (member.deletionRequestedAt) continue;
    const sourceKey = `member:${member._id}`;
    queue.set(sourceKey, taskMap.get(sourceKey) || {
      sourceKey,
      sourceType: 'member',
      sourceId: String(member._id),
      branch: String(member.branch),
      name: `${member.firstName} ${member.lastName}`.trim(),
      phone: member.phone || '',
      reason: member.status === 'visitor' ? 'New visitor follow-up' : 'Pastoral check-in',
      status: 'open',
      dueAt: null,
      interactions: [],
      updatedAt: member.updatedAt,
    });
  }

  for (const contact of contacts) {
    if (!contact.followUpNeeded || contact.convertedMember) continue;
    const department = departmentMap.get(String(contact.department));
    if (!department?.trackOutreachContacts) continue;
    const contactBranch = contact.branch || (department.branch ? String(department.branch) : null);
    if (branchId && contactBranch && contactBranch !== String(branchId)) continue;
    if (allowedBranches && contactBranch && !allowedBranches.has(contactBranch)) continue;
    const sourceId = contact.clientEventId || String(contact._id);
    const sourceKey = `evangelism_contact:${sourceId}`;
    queue.set(sourceKey, taskMap.get(sourceKey) || {
      sourceKey,
      sourceType: 'evangelism_contact',
      sourceId,
      branch: contactBranch,
      name: contact.name || 'Outreach contact',
      phone: contact.phone || '',
      location: contact.location || '',
      reason: 'Evangelism follow-up',
      outreachOutcome: contact.outcome || '',
      status: 'open',
      dueAt: contact.followUpDate || null,
      interactions: [],
      updatedAt: contact.contactedAt,
    });
  }

  for (const task of savedTasks) {
    if (!branchId || !task.branch || String(task.branch) === String(branchId)) {
      if (allowedBranches && task.branch && !allowedBranches.has(String(task.branch))) continue;
      if (!task.branch && task.sourceType !== 'evangelism_contact') continue;
      if (task.sourceType === 'evangelism_contact' && !task.branch) {
        queue.set(task.sourceKey, task);
      } else if (!queue.has(task.sourceKey)) {
        queue.set(task.sourceKey, task);
      }
    }
  }

  return [...queue.values()].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
    if (!a.dueAt) return b.dueAt ? 1 : 0;
    if (!b.dueAt) return -1;
    return new Date(a.dueAt) - new Date(b.dueAt);
  });
}

// Last list shown this session, so returning to the screen draws immediately.
// Keyed by token so one user never sees another's list.
const recent = new Map();

export async function loadCallCenterQueue({ branchId, onCached } = {}) {
  const key = `${localStorage.getItem('token')}|${branchId || ''}`;
  if (recent.has(key)) onCached?.(recent.get(key));
  const db = await getDB();
  const user = getCurrentUser();
  const allowedBranches = user?.role === 'national_admin'
    ? null
    : new Set((user?.branches || []).map(String));
  const [members, departments, contacts, savedTasks, branches] = await Promise.all([
    db.getAll('members'),
    db.getAll('departments'),
    db.getAll('evangelismContacts'),
    db.getAll('callCenterTasks'),
    db.getAll('branches'),
  ]);
  const localTasks = buildLocalQueue({ branchId, members, departments, contacts, savedTasks, branches, allowedBranches });
  if (!recent.has(key)) onCached?.({ tasks: localTasks, totals: summarize(localTasks) });

  if (navigator.onLine) {
    const query = branchId ? `?branchId=${encodeURIComponent(branchId)}` : '';
    let response;
    try {
      // Nothing saved yet: show the first rows while the full list downloads.
      if (!recent.has(key) && !localTasks.length) {
        const first = await fetch(`/api/call-center${query ? `${query}&` : '?'}limit=50`, {
          headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` },
        });
        const page = first.ok ? await first.json() : null;
        if (page?.tasks?.length) {
          onCached?.({
            ...page,
            warning: page.total > page.tasks.length
              ? `Showing the first ${page.tasks.length} of ${page.total}. Counts and search are incomplete while the rest loads.`
              : '',
          });
        }
      }
      response = await fetch(`/api/call-center${query}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` },
      });
    } catch {
      return {
        tasks: localTasks,
        totals: summarize(localTasks),
        warning: 'The server could not be reached. Showing the saved call queue.',
      };
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load the call queue.');
    const remoteKeys = new Set(data.tasks.map((task) => task.sourceKey));
    const localOnlyTasks = buildLocalQueue({ branchId, members, departments, contacts, savedTasks, branches, allowedBranches })
      .filter((task) => !remoteKeys.has(task.sourceKey));
    const tasks = [...data.tasks, ...localOnlyTasks];
    const tx = db.transaction('callCenterTasks', 'readwrite');
    await Promise.all(data.tasks.map((task) => tx.store.put(task)));
    await tx.done;
    const result = {
      ...data,
      tasks,
      totals: summarize(tasks),
    };
    recent.set(key, result);
    onCached?.(result);
    return result;
  }

  const tasks = buildLocalQueue({ branchId, members, departments, contacts, savedTasks, branches, allowedBranches });
  return {
    tasks,
    totals: summarize(tasks),
  };
}

export async function recordCallInteraction(task, { outcome, notes, nextFollowUpAt }) {
  recent.clear();
  if (!CONTACT_OUTCOMES.has(outcome)) throw new Error('Choose a valid call outcome.');
  if (outcome === 'follow_up' && !nextFollowUpAt) {
    throw new Error('Choose a date for the next call.');
  }
  if (task.sourceType === 'member' && String(task.sourceId).startsWith('local-')) {
    throw new Error('This member is still syncing. Try again once their record has synced.');
  }

  const db = await getDB();
  const call = {
    clientEventId: crypto.randomUUID(),
    outcome,
    notes: String(notes || '').trim(),
    nextFollowUpAt: nextFollowUpAt || null,
  };
  const interaction = { ...call, calledAt: new Date().toISOString() };
  const updated = {
    ...task,
    status: outcome === 'resolved' ? 'completed' : 'open',
    dueAt: outcome === 'resolved' ? null : call.nextFollowUpAt,
    interactions: [...(task.interactions || []), interaction],
    updatedAt: interaction.calledAt,
  };

  await db.put('callCenterTasks', updated);
  await queueWrite({
    method: 'POST',
    url: '/api/call-center',
    body: {
      sourceType: task.sourceType,
      sourceId: task.sourceId,
      call,
    },
  });

  return updated;
}

export async function scheduleMemberFollowUp(member, { reason, dueAt }) {
  recent.clear();
  const memberId = String(member._id);
  if (member.pendingSync || memberId.startsWith('local-')) {
    throw new Error('This person is still syncing. Try scheduling the follow-up once their record has synced.');
  }
  const db = await getDB();
  const sourceKey = `member:${memberId}`;
  const existing = await db.get('callCenterTasks', sourceKey);
  const updated = {
    ...(existing || {}),
    sourceKey,
    sourceType: 'member',
    sourceId: memberId,
    branch: String(member.branch),
    name: `${member.firstName} ${member.lastName}`.trim(),
    phone: member.phone || '',
    reason: String(reason || '').trim(),
    status: 'open',
    dueAt: dueAt || null,
    interactions: existing?.interactions || [],
    statusHistory: existing?.statusHistory || [],
    updatedAt: new Date().toISOString(),
  };
  await db.put('callCenterTasks', updated);
  await queueWrite({
    method: 'POST',
    url: '/api/call-center',
    body: { action: 'schedule', sourceType: 'member', sourceId: memberId, reason: updated.reason, dueAt: updated.dueAt },
  });
  return updated;
}

export async function reopenCallTask(task, dueAt = null) {
  recent.clear();
  const db = await getDB();
  const updated = {
    ...task,
    status: 'open',
    dueAt,
    statusHistory: [
      ...(task.statusHistory || []),
      { status: 'open', changedAt: new Date().toISOString(), reason: 'reopened' },
    ],
    updatedAt: new Date().toISOString(),
  };
  await db.put('callCenterTasks', updated);
  await queueWrite({
    method: 'PATCH',
    url: `/api/call-center?sourceKey=${encodeURIComponent(task.sourceKey)}`,
    body: { status: 'open', dueAt },
  });
  return updated;
}
