const { classify } = require('./lib/errors');
const { connectDB } = require('./lib/db');
const { requireAuth, assertBranchAccess } = require('./lib/auth');
const Branch = require('./models/Branch');
const Church = require('./models/Church');
const Member = require('./models/Member');
const Department = require('./models/Department');
const EvangelismContact = require('./models/EvangelismContact');
const CallCenterTask = require('./models/CallCenterTask');

const OUTCOMES = new Set(['no_answer', 'reached', 'voicemail', 'follow_up', 'resolved', 'wrong_number']);

function canAccessDepartment(authUser, department) {
  if (authUser.role === 'national_admin' || department.scope === 'national') return true;
  return (authUser.branches || []).map(String).includes(String(department.branch));
}

function branchQuery(authUser, branchId) {
  if (branchId) {
    if (!/^[a-f\d]{24}$/i.test(branchId)) {
      const error = new Error('Invalid branch ID');
      error.statusCode = 400;
      throw error;
    }
    assertBranchAccess(authUser, branchId);
    return { branch: branchId };
  }
  if (authUser.role === 'national_admin') return {};
  const branches = (authUser.branches || []).map(String);
  return branches.length ? { branch: { $in: branches } } : { branch: { $in: [] } };
}

function publicTask(task) {
  return {
    sourceKey: task.sourceKey,
    sourceType: task.sourceType,
    sourceId: task.sourceId,
    branch: task.branch ? String(task.branch) : null,
    name: task.name,
    phone: task.phone || '',
    location: task.location || '',
    reason: task.reason,
    outreachOutcome: task.outreachOutcome || '',
    status: task.status,
    dueAt: task.dueAt || null,
    interactions: task.interactions || [],
    statusHistory: task.statusHistory || [],
    updatedAt: task.updatedAt,
  };
}

async function loadQueue(authUser, branchId) {
  const memberQuery = branchQuery(authUser, branchId);
  const allowedBranchQuery = branchId
    ? { _id: branchId }
    : authUser.role === 'national_admin'
      ? {}
      : { _id: { $in: authUser.branches || [] } };
  const permittedBranches = branchId
    ? [String(branchId)]
    : (authUser.branches || []).map(String);
  const departmentFilter = authUser.role === 'national_admin'
    ? { trackOutreachContacts: true }
    : {
        trackOutreachContacts: true,
        $or: [
          { scope: 'national' },
          { branch: { $in: permittedBranches } },
        ],
      };
  const taskFilter = branchQuery(authUser, branchId);
  if (branchId) {
    taskFilter.$or = [{ branch: branchId }, { branch: null, sourceType: 'evangelism_contact' }];
    delete taskFilter.branch;
  } else if (authUser.role !== 'national_admin') {
    taskFilter.$or = [
      { branch: { $in: permittedBranches } },
      { branch: null, sourceType: 'evangelism_contact' },
    ];
    delete taskFilter.branch;
  }

  const [branches, departments, savedTasks] = await Promise.all([
    Branch.find(allowedBranchQuery).select('_id church atRiskWeeksThreshold').lean(),
    Department.find(departmentFilter).select('_id scope branch trackOutreachContacts').lean(),
    CallCenterTask.find(taskFilter).sort({ updatedAt: -1 }).limit(2000).lean(),
  ]);
  const [churches, contacts] = await Promise.all([
    Church.find({ _id: { $in: branches.map((branch) => branch.church) } })
      .select('defaultSettings.atRiskWeeksThreshold')
      .lean(),
    departments.length
      ? EvangelismContact.find({
          department: { $in: departments.map((department) => department._id) },
          followUpNeeded: true,
          convertedMember: null,
        }).select('department branch clientEventId name phone location outcome followUpDate contactedAt')
          .sort({ contactedAt: -1 })
          .limit(1000)
          .lean()
      : [],
  ]);
  const churchThresholds = new Map(
    churches.map((church) => [String(church._id), church.defaultSettings?.atRiskWeeksThreshold || 4])
  );
  const atRiskCriteria = branches.map((branch) => {
    const threshold = branch.atRiskWeeksThreshold || churchThresholds.get(String(branch.church)) || 4;
    const cutoff = new Date(Date.now() - threshold * 7 * 24 * 60 * 60 * 1000);
    return {
      branch: branch._id,
      status: { $ne: 'visitor' },
      $or: [{ lastAttendedAt: { $lt: cutoff } }, { lastAttendedAt: { $exists: false } }],
    };
  });
  const memberFilter = {
    $and: [
      memberQuery,
      { deletionRequestedAt: { $exists: false } },
      {
        $or: [
          { status: 'visitor' },
          { status: 'at-risk' },
          ...atRiskCriteria,
        ],
      },
    ],
  };
  const members = await Member.find(memberFilter)
    .select('_id branch status firstName lastName phone lastAttendedAt createdAt updatedAt deletionRequestedAt')
    .sort({ createdAt: -1 })
    .limit(1000)
    .lean();
  const savedBySource = new Map(savedTasks.map((task) => [task.sourceKey, task]));
  const resultBySource = new Map();

  for (const member of members) {
    const sourceKey = `member:${member._id}`;
    const task = savedBySource.get(sourceKey);
    resultBySource.set(sourceKey, task ? publicTask(task) : {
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

  const departmentById = new Map(departments.map((department) => [String(department._id), department]));
  for (const contact of contacts) {
    const department = departmentById.get(String(contact.department));
    if (!department) continue;
    const contactBranch = contact.branch || department.branch;
    if (branchId && contactBranch && String(contactBranch) !== String(branchId)) continue;
    if (
      !branchId &&
      authUser.role !== 'national_admin' &&
      contactBranch &&
      !permittedBranches.includes(String(contactBranch))
    ) continue;
    const sourceId = contact.clientEventId || String(contact._id);
    const sourceKey = `evangelism_contact:${sourceId}`;
    const task = savedBySource.get(sourceKey);
    resultBySource.set(sourceKey, task ? publicTask(task) : {
      sourceKey,
      sourceType: 'evangelism_contact',
      sourceId,
      branch: contactBranch ? String(contactBranch) : null,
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
    if (!resultBySource.has(task.sourceKey)) {
      resultBySource.set(task.sourceKey, publicTask(task));
    }
  }

  const tasks = [...resultBySource.values()].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
    const aDue = a.dueAt ? new Date(a.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
    const bDue = b.dueAt ? new Date(b.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
    return aDue - bDue;
  });
  return {
    tasks,
    totals: {
      open: tasks.filter((task) => task.status === 'open').length,
      completed: tasks.filter((task) => task.status === 'completed').length,
      members: tasks.filter((task) => task.status === 'open' && task.sourceType === 'member').length,
      evangelism: tasks.filter((task) => task.status === 'open' && task.sourceType === 'evangelism_contact').length,
    },
  };
}

async function resolveSource(authUser, sourceType, sourceId) {
  if (sourceType === 'member') {
    if (!/^[a-f\d]{24}$/i.test(sourceId)) {
      return { error: { statusCode: 400, message: 'Invalid member ID' } };
    }
    const member = await Member.findById(sourceId);
    if (!member) return { error: { statusCode: 404, message: 'Member not found' } };
    assertBranchAccess(authUser, member.branch);
    return {
      sourceKey: `member:${member._id}`,
      branch: member.branch,
      name: `${member.firstName} ${member.lastName}`.trim(),
      phone: member.phone || '',
      reason: member.status === 'visitor' ? 'New visitor follow-up' : 'Pastoral check-in',
    };
  }

  if (sourceType === 'evangelism_contact') {
    const contact = await EvangelismContact.findOne({
      $or: [{ clientEventId: sourceId }, ...( /^[a-f\d]{24}$/i.test(sourceId) ? [{ _id: sourceId }] : [])],
    });
    if (!contact) return { error: { statusCode: 404, message: 'Outreach contact not found' } };
    const department = await Department.findById(contact.department);
    if (!department || !canAccessDepartment(authUser, department)) {
      return { error: { statusCode: 403, message: 'Not authorized for this outreach contact' } };
    }
    if (contact.branch) assertBranchAccess(authUser, contact.branch);
    return {
      sourceKey: `evangelism_contact:${contact.clientEventId || String(contact._id)}`,
      branch: contact.branch || department.branch || null,
      name: contact.name || 'Outreach contact',
      phone: contact.phone || '',
      location: contact.location || '',
      reason: 'Evangelism follow-up',
      outreachOutcome: contact.outcome || '',
    };
  }

  return { error: { statusCode: 400, message: 'Invalid call follow-up source' } };
}

exports.handler = async (event) => {
  try {
    await connectDB();
    const authUser = await requireAuth(event, 'call-center');
    const params = event.queryStringParameters || {};

    if (event.httpMethod === 'GET') {
      const queue = await loadQueue(authUser, params.branchId);
      // ?limit returns the most urgent rows with totals for the whole queue.
      const limit = Math.min(Number.parseInt(params.limit, 10) || 0, 200);
      const body = limit > 0 ? { ...queue, tasks: queue.tasks.slice(0, limit), total: queue.tasks.length } : queue;
      return { statusCode: 200, body: JSON.stringify(body) };
    }

    if (event.httpMethod === 'POST') {
      const payload = JSON.parse(event.body || '{}');
      if (payload.action === 'schedule') {
        if (
          payload.sourceType !== 'member' ||
          typeof payload.sourceId !== 'string' ||
          typeof payload.reason !== 'string' ||
          !payload.reason.trim() ||
          payload.reason.trim().length > 200
        ) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Choose a person and enter a follow-up reason of 200 characters or fewer' }) };
        }
        const source = await resolveSource(authUser, payload.sourceType, payload.sourceId);
        if (source.error) {
          return { statusCode: source.error.statusCode, body: JSON.stringify({ error: source.error.message }) };
        }
        const dueAt = payload.dueAt ? new Date(payload.dueAt) : null;
        if (dueAt && Number.isNaN(dueAt.getTime())) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Invalid follow-up date' }) };
        }

        let task = await CallCenterTask.findOne({ sourceKey: source.sourceKey });
        if (!task) {
          try {
            task = await CallCenterTask.create({
              ...source,
              sourceType: payload.sourceType,
              sourceId: payload.sourceId,
              reason: payload.reason.trim(),
              dueAt: dueAt || undefined,
              status: 'open',
              interactions: [],
              createdBy: authUser.userId,
            });
          } catch (createError) {
            if (createError.code !== 11000) throw createError;
            task = await CallCenterTask.findOne({ sourceKey: source.sourceKey });
          }
        }
        if (task) {
          const changed = task.status !== 'open' ||
            task.reason !== payload.reason.trim() ||
            String(task.dueAt || '') !== String(dueAt || '');
          task.name = source.name;
          task.phone = source.phone;
          task.branch = source.branch;
          task.reason = payload.reason.trim();
          task.status = 'open';
          task.dueAt = dueAt || undefined;
          if (changed) {
            task.statusHistory.push({
              status: 'open',
              changedAt: new Date(),
              changedBy: authUser.userId,
              reason: 'scheduled',
            });
          }
          await task.save();
        }
        return { statusCode: 200, body: JSON.stringify(publicTask(task)) };
      }

      const call = payload.call || {};
      if (!['member', 'evangelism_contact'].includes(payload.sourceType) ||
        typeof payload.sourceId !== 'string' ||
        !payload.sourceId ||
        typeof call.clientEventId !== 'string' ||
        !call.clientEventId ||
        !OUTCOMES.has(call.outcome)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'A source and valid call outcome are required' }) };
      }
      if (typeof call.clientEventId !== 'string' || call.clientEventId.length > 100) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Invalid call event ID' }) };
      }
      if (call.notes && (typeof call.notes !== 'string' || call.notes.length > 2000)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Call notes must be 2000 characters or fewer' }) };
      }
      if (call.outcome === 'follow_up' && !call.nextFollowUpAt) {
        return { statusCode: 400, body: JSON.stringify({ error: 'A next follow-up date is required when the outcome is call again' }) };
      }
      const source = await resolveSource(authUser, payload.sourceType, String(payload.sourceId));
      if (source.error) {
        return { statusCode: source.error.statusCode, body: JSON.stringify({ error: source.error.message }) };
      }

      let task = await CallCenterTask.findOne({ sourceKey: source.sourceKey });
      if (!task) {
        try {
          task = await CallCenterTask.create({
            ...source,
            sourceType: payload.sourceType,
            sourceId: String(payload.sourceId),
            status: 'open',
            interactions: [],
            createdBy: authUser.userId,
          });
        } catch (createError) {
          if (createError.code !== 11000) throw createError;
          task = await CallCenterTask.findOne({ sourceKey: source.sourceKey });
        }
      }

      const alreadyRecorded = task.interactions.some((interaction) => interaction.clientEventId === call.clientEventId);
      if (alreadyRecorded) {
        return { statusCode: 200, body: JSON.stringify(publicTask(task)) };
      }

      const nextFollowUpAt = call.nextFollowUpAt ? new Date(call.nextFollowUpAt) : null;
      if (nextFollowUpAt && Number.isNaN(nextFollowUpAt.getTime())) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Invalid follow-up date' }) };
      }
      task.interactions.push({
        clientEventId: call.clientEventId,
        calledAt: new Date(),
        calledBy: authUser.userId,
        outcome: call.outcome,
        notes: call.notes || '',
        nextFollowUpAt: nextFollowUpAt || undefined,
      });
      task.name = source.name;
      task.phone = source.phone;
      task.branch = source.branch;
      task.reason = source.reason;
      if (source.location !== undefined) task.location = source.location;
      if (source.outreachOutcome !== undefined) task.outreachOutcome = source.outreachOutcome;
      const previousStatus = task.status;
      task.status = call.outcome === 'resolved' ? 'completed' : 'open';
      task.dueAt = task.status === 'completed' ? null : nextFollowUpAt;
      if (task.status !== previousStatus) {
        task.statusHistory.push({
          status: task.status,
          changedAt: new Date(),
          changedBy: authUser.userId,
          reason: `call_${call.outcome}`,
        });
      }
      const saved = await task.save();
      return { statusCode: 201, body: JSON.stringify(publicTask(saved)) };
    }

    if (event.httpMethod === 'PATCH' && params.sourceKey) {
      const task = await CallCenterTask.findOne({ sourceKey: params.sourceKey });
      if (!task) return { statusCode: 404, body: JSON.stringify({ error: 'Follow-up not found' }) };
      const source = await resolveSource(authUser, task.sourceType, task.sourceId);
      if (source.error) {
        return { statusCode: source.error.statusCode, body: JSON.stringify({ error: source.error.message }) };
      }
      const payload = JSON.parse(event.body || '{}');
      if (payload.status !== 'open') {
        return { statusCode: 400, body: JSON.stringify({ error: 'Only reopening a follow-up is supported' }) };
      }
      const dueAt = payload.dueAt ? new Date(payload.dueAt) : null;
      if (dueAt && Number.isNaN(dueAt.getTime())) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Invalid follow-up date' }) };
      }
      if (task.status !== 'open') {
        task.status = 'open';
        task.dueAt = dueAt;
        task.statusHistory.push({
          status: 'open',
          changedAt: new Date(),
          changedBy: authUser.userId,
          reason: 'reopened',
        });
        await task.save();
      }
      return { statusCode: 200, body: JSON.stringify(publicTask(task)) };
    }

    return { statusCode: 405, body: 'Method not allowed' };
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('call-center error:', err);
    return {
      statusCode: err.statusCode || 500,
      body: JSON.stringify({ error: err.statusCode ? err.message : 'Something went wrong. Please try again.' }),
    };
  }
};
