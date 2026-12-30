const { classify } = require('./lib/errors');
const mongoose = require('mongoose');
const { connectDB } = require('./lib/db');
const { requireAuth, assertBranchAccess } = require('./lib/auth');
const CheckIn = require('./models/CheckIn');
const Member = require('./models/Member');

exports.handler = async (event) => {
  try {
    await connectDB();
    const authUser = await requireAuth(event, 'checkins');
    const params = event.queryStringParameters || {};

    if (event.httpMethod === 'GET') {
      if (!params.branchId) {
        return { statusCode: 400, body: JSON.stringify({ error: 'branchId is required' }) };
      }
      assertBranchAccess(authUser, params.branchId);

      let dateQuery = {};
      if (params.startDate && params.endDate) {
        const start = new Date(params.startDate);
        start.setHours(0, 0, 0, 0);
        const end = new Date(params.endDate);
        end.setHours(23, 59, 59, 999);
        dateQuery = { $gte: start, $lte: end };
      } else {
        const start = params.serviceDate ? new Date(params.serviceDate) : new Date();
        start.setHours(0, 0, 0, 0);
        const end = new Date(start);
        end.setDate(end.getDate() + 1);
        dateQuery = { $gte: start, $lt: end };
      }

      const checkinQuery = {
        branch: params.branchId,
        serviceDate: dateQuery,
      };
      if (params.serviceName === 'Sunday Service') {
        checkinQuery.$and = [{ $or: [{ serviceName: params.serviceName }, { serviceName: { $exists: false } }] }];
      } else if (params.serviceName) {
        checkinQuery.serviceName = params.serviceName;
      }
      if (params.serviceTime === '09:00' && params.serviceName === 'Sunday Service') {
        checkinQuery.$and ||= [];
        checkinQuery.$and.push({ $or: [{ serviceTime: params.serviceTime }, { serviceTime: { $exists: false } }] });
      } else if (params.serviceTime) {
        checkinQuery.serviceTime = params.serviceTime;
      }
      const checkins = await CheckIn.find(checkinQuery).sort({ createdAt: -1 });

      // Net out reversals: a reversal marker never counts itself, and
      // whatever it points at (by clientEventId) is excluded too — the
      // caller only ever sees the currently-effective check-ins.
      const reversedIds = new Set(checkins.filter((c) => c.reversalOf).map((c) => c.reversalOf));
      const effective = checkins.filter((c) => !c.reversalOf && !reversedIds.has(c.clientEventId));

      return { statusCode: 200, body: JSON.stringify(effective) };
    }

    if (event.httpMethod === 'POST') {
      const payload = JSON.parse(event.body || '{}');
      if (Array.isArray(payload.checkins)) {
        if (payload.checkins.length === 0) {
          return { statusCode: 200, body: JSON.stringify([]) };
        }

        const clientEventIds = new Set();
        const memberIds = new Set();
        const branchIds = new Set();
        for (const checkin of payload.checkins) {
          if (
            !checkin ||
            !mongoose.isValidObjectId(checkin.branch) ||
            !mongoose.isValidObjectId(checkin.member) ||
            typeof checkin.clientEventId !== 'string' ||
            !checkin.clientEventId ||
            clientEventIds.has(checkin.clientEventId)
          ) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Batch check-ins must have unique event IDs and include branch and member' }) };
          }
          assertBranchAccess(authUser, checkin.branch);
          clientEventIds.add(checkin.clientEventId);
          memberIds.add(String(checkin.member));
          branchIds.add(String(checkin.branch));
        }

        const validMembers = await Member.find({
          _id: { $in: [...memberIds] },
          branch: { $in: [...branchIds] },
        }).select('_id branch');
        const validMemberBranches = new Set(validMembers.map((member) => `${member.branch}:${member._id}`));
        if (payload.checkins.some((checkin) => !validMemberBranches.has(`${checkin.branch}:${checkin.member}`))) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Every check-in member must belong to its selected branch' }) };
        }

        const existing = await CheckIn.find({ clientEventId: { $in: [...clientEventIds] } });
        const existingById = new Map(existing.map((checkin) => [checkin.clientEventId, checkin]));
        for (const checkin of payload.checkins) {
          const previous = existingById.get(checkin.clientEventId);
          if (
            previous &&
            (String(previous.branch) !== String(checkin.branch) ||
              String(previous.member) !== String(checkin.member) ||
              String(previous.event || '') !== String(checkin.event || '') ||
              new Date(previous.serviceDate).getTime() !== new Date(checkin.serviceDate).getTime() ||
              (previous.serviceName || 'Sunday Service') !== (checkin.serviceName || 'Sunday Service') ||
              (previous.serviceTime || '09:00') !== (checkin.serviceTime || '09:00') ||
              (previous.reversalOf || '') !== (checkin.reversalOf || ''))
          ) {
            return { statusCode: 409, body: JSON.stringify({ error: 'A clientEventId cannot be reused for a different check-in' }) };
          }
        }
        const existingIds = new Set(existingById.keys());
        const newCheckins = payload.checkins
          .filter((checkin) => !existingIds.has(checkin.clientEventId))
          .map((checkin) => ({ ...checkin, checkedInBy: authUser.userId }));

        if (newCheckins.length > 0) {
          await CheckIn.insertMany(newCheckins);
          const latestByMember = new Map();
          for (const checkin of newCheckins) {
            if (checkin.reversalOf) continue;
            const previous = latestByMember.get(String(checkin.member));
            if (!previous || new Date(checkin.serviceDate) > new Date(previous)) {
              latestByMember.set(String(checkin.member), checkin.serviceDate);
            }
          }
          const updates = [...latestByMember].map(([memberId, serviceDate]) => ({
            updateOne: {
              filter: { _id: memberId },
              update: { $max: { lastAttendedAt: serviceDate } },
            },
          }));
          if (updates.length > 0) await Member.bulkWrite(updates);
        }

        const saved = await CheckIn.find({ clientEventId: { $in: [...clientEventIds] } });
        return { statusCode: 200, body: JSON.stringify(saved) };
      }

      if (!payload.branch || !payload.member || !payload.clientEventId) {
        return { statusCode: 400, body: JSON.stringify({ error: 'branch, member, and clientEventId are required' }) };
      }
      assertBranchAccess(authUser, payload.branch);

      // Idempotent: a retried offline sync never double-records the
      // same check-in.
      const existing = await CheckIn.findOne({ clientEventId: payload.clientEventId });
      if (existing) {
        assertBranchAccess(authUser, existing.branch);
        return { statusCode: 200, body: JSON.stringify(existing) };
      }

      if (!(await Member.exists({ _id: payload.member, branch: payload.branch }))) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Member must belong to the selected branch' }) };
      }

      const checkin = await CheckIn.create({
        ...payload,
        serviceDate: payload.serviceDate || new Date(),
        checkedInBy: authUser.userId,
      });

      // A reversal shouldn't push lastAttendedAt forward — it's
      // undoing an attendance record, not creating a new one. Known,
      // acceptable limitation: undoing doesn't retroactively restore
      // lastAttendedAt to whatever it was before the mistaken check-in
      // if there's no other check-in to fall back to — a rare enough
      // edge case not worth a full recomputation for.
      if (!payload.reversalOf) {
        await Member.findByIdAndUpdate(payload.member, { lastAttendedAt: checkin.serviceDate });
      }

      return { statusCode: 201, body: JSON.stringify(checkin) };
    }

    return { statusCode: 405, body: 'Method not allowed' };
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('checkins error:', err);
    return {
      statusCode: err.statusCode || 500,
      body: JSON.stringify({ error: err.statusCode ? err.message : 'Something went wrong. Please try again.' }),
    };
  }
};
