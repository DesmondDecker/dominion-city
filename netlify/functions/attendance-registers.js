const { classify } = require('./lib/errors');
const mongoose = require('mongoose');
const { connectDB } = require('./lib/db');
const { requireAuth, assertBranchAccess } = require('./lib/auth');
const AttendanceRegister = require('./models/AttendanceRegister');
const Member = require('./models/Member');
const CallCenterTask = require('./models/CallCenterTask');

async function createAbsentFollowUps(register, authUser) {
  const absentRows = register.attendance.filter((row) => row.status === 'absent');
  if (!absentRows.length) return;

  const absentIds = absentRows.map((row) => row.member);
  const members = await Member.find({ _id: { $in: absentIds }, branch: register.branch })
    .select('_id firstName lastName phone')
    .lean();
  const serviceDate = register.serviceDate.toISOString().slice(0, 10);
  const reason = `Missed service: ${register.serviceName} (${serviceDate})`;
  const dueAt = new Date();

  for (const member of members) {
    const sourceKey = `member:${member._id}`;
    let task = await CallCenterTask.findOne({ sourceKey });
    if (task) {
      const wasCompleted = task.status === 'completed';
      task.name = `${member.firstName} ${member.lastName}`.trim();
      task.phone = member.phone || '';
      task.branch = register.branch;
      task.reason = reason;
      task.dueAt = dueAt;
      task.status = 'open';
      if (wasCompleted) {
        task.statusHistory.push({
          status: 'open',
          changedAt: dueAt,
          changedBy: authUser.userId,
          reason: 'Reopened after missed service attendance',
        });
      }
      await task.save();
    } else {
      try {
        await CallCenterTask.create({
          sourceKey,
          sourceType: 'member',
          sourceId: String(member._id),
          branch: register.branch,
          name: `${member.firstName} ${member.lastName}`.trim(),
          phone: member.phone || '',
          reason,
          status: 'open',
          dueAt,
          createdBy: authUser.userId,
        });
      } catch (error) {
        if (error.code !== 11000) throw error;
        const existing = await CallCenterTask.findOne({ sourceKey });
        if (!existing) throw error;
        const wasCompleted = existing.status === 'completed';
        existing.name = `${member.firstName} ${member.lastName}`.trim();
        existing.phone = member.phone || '';
        existing.branch = register.branch;
        existing.reason = reason;
        existing.dueAt = dueAt;
        existing.status = 'open';
        if (wasCompleted) {
          existing.statusHistory.push({
            status: 'open',
            changedAt: dueAt,
            changedBy: authUser.userId,
            reason: 'Reopened after missed service attendance',
          });
        }
        await existing.save();
      }
    }
  }
}

function dayStart(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

function identityFrom(value) {
  const date = dayStart(value.serviceDate);
  const [hours, minutes] = (value.serviceTime || '').split(':').map(Number);
  if (
    !mongoose.isValidObjectId(value.branch) ||
    typeof value.serviceName !== 'string' ||
    !value.serviceName.trim() ||
    !date ||
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return null;
  }
  return {
    branch: value.branch,
    serviceName: value.serviceName.trim(),
    serviceDate: date,
    serviceTime: value.serviceTime,
  };
}

exports.handler = async (event) => {
  try {
    await connectDB();
    const authUser = await requireAuth(event, 'attendance-registers');
    const params = event.queryStringParameters || {};

    if (event.httpMethod === 'GET') {
      if (params.list === 'day') {
        const serviceDate = dayStart(params.serviceDate);
        if (!mongoose.isValidObjectId(params.branchId) || !serviceDate) {
          return {
            statusCode: 400,
            body: JSON.stringify({ error: 'A valid branchId and serviceDate are required' }),
          };
        }
        assertBranchAccess(authUser, params.branchId);
        const registers = await AttendanceRegister.find({
          branch: params.branchId,
          serviceDate,
        }).select('branch serviceName serviceDate serviceTime status attendance');
        return { statusCode: 200, body: JSON.stringify(registers) };
      }

      const identity = identityFrom({ ...params, branch: params.branchId });
      if (!identity) {
        return {
          statusCode: 400,
          body: JSON.stringify({ error: 'branchId, serviceName, serviceDate, and serviceTime are required' }),
        };
      }
      assertBranchAccess(authUser, identity.branch);
      const register = await AttendanceRegister.findOne({
        branch: identity.branch,
        serviceName: identity.serviceName,
        serviceDate: identity.serviceDate,
        serviceTime: identity.serviceTime,
      });
      return { statusCode: 200, body: JSON.stringify(register) };
    }

    if (event.httpMethod === 'PUT') {
      const payload = JSON.parse(event.body || '{}');
      const identity = identityFrom(payload);
      if (!identity || !Array.isArray(payload.attendance)) {
        return {
          statusCode: 400,
          body: JSON.stringify({ error: 'A valid service and attendance list are required' }),
        };
      }
      if (payload.status !== 'draft' && payload.status !== 'finalized') {
        return { statusCode: 400, body: JSON.stringify({ error: 'status must be draft or finalized' }) };
      }
      assertBranchAccess(authUser, identity.branch);

      const seenMembers = new Set();
      for (const row of payload.attendance) {
        if (
          !row ||
          !mongoose.isValidObjectId(row.member) ||
          !['present', 'absent', 'unmarked'].includes(row.status) ||
          seenMembers.has(String(row.member))
        ) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Attendance entries must have unique members and valid statuses' }) };
        }
        seenMembers.add(String(row.member));
      }

      const validMembers = await Member.find({
        _id: { $in: [...seenMembers] },
        branch: identity.branch,
      }).select('_id');
      if (validMembers.length !== seenMembers.size) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Every attendee must be a member of the selected branch' }) };
      }

      let register = await AttendanceRegister.findOne(identity);
      const now = new Date();
      const auditTrail = [];
      if (!register) {
        register = new AttendanceRegister({
          ...identity,
          status: 'draft',
          attendance: [],
          auditTrail: [{ action: 'register_created', changedAt: now, changedBy: authUser.userId }],
        });
      }

      const currentStatuses = new Map(register.attendance.map((row) => [String(row.member), row.status]));
      register.attendance = payload.attendance.map((row) => {
        const memberId = String(row.member);
        const previousStatus = currentStatuses.get(memberId) || 'unmarked';
        if (previousStatus !== row.status) {
          auditTrail.push({
            action: 'attendance_changed',
            member: row.member,
            fromStatus: previousStatus,
            toStatus: row.status,
            changedAt: now,
            changedBy: authUser.userId,
          });
        }
        return {
          member: row.member,
          status: row.status,
          updatedAt: now,
          updatedBy: authUser.userId,
        };
      });

      if (payload.status === 'finalized' && register.status !== 'finalized') {
        register.status = 'finalized';
        register.finalizedAt = now;
        register.finalizedBy = authUser.userId;
        auditTrail.push({ action: 'register_finalized', changedAt: now, changedBy: authUser.userId });
      }
      if (register.status === 'finalized' && payload.status === 'draft') {
        return { statusCode: 409, body: JSON.stringify({ error: 'A finalized register cannot be changed back to draft' }) };
      }

      register.auditTrail.push(...auditTrail);
      register.auditTrail = register.auditTrail.slice(-500);
      await register.save();
      if (register.status === 'finalized') {
        await createAbsentFollowUps(register, authUser);
      }
      return { statusCode: 200, body: JSON.stringify(register) };
    }

    return { statusCode: 405, body: 'Method not allowed' };
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('attendance-registers error:', err);
    return {
      statusCode: err.statusCode || 500,
      body: JSON.stringify({ error: err.statusCode ? err.message : 'Something went wrong. Please try again.' }),
    };
  }
};
