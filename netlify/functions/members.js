const { classify } = require('./lib/errors');
const { connectDB } = require('./lib/db');
const { requireAuth, assertBranchAccess } = require('./lib/auth');
const Member = require('./models/Member');

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizePhone(value) {
  return String(value || '').replace(/[^\d+]/g, '');
}

function validDateOfBirth(value) {
  if (!value) return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function importRowError(row) {
  if (!row || typeof row !== 'object' ||
      typeof row.firstName !== 'string' || !row.firstName.trim() || row.firstName.trim().length > 120 ||
      typeof row.lastName !== 'string' || !row.lastName.trim() || row.lastName.trim().length > 120) {
    return 'firstName and lastName are required and must be 120 characters or fewer';
  }
  if (row.phone != null && (typeof row.phone !== 'string' || row.phone.length > 80)) return 'phone must be 80 characters or fewer';
  if (row.email != null && (typeof row.email !== 'string' || row.email.length > 254 ||
      (row.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email.trim())))) return 'email must be valid and 254 characters or fewer';
  if (row.address != null && (typeof row.address !== 'string' || row.address.length > 240)) return 'address must be 240 characters or fewer';
  if (row.occupation != null && (typeof row.occupation !== 'string' || row.occupation.length > 120)) return 'occupation must be 120 characters or fewer';
  if (!['member', 'visitor', 'at-risk'].includes(row.status || 'member')) return 'status must be member, visitor, or at-risk';
  if (!validDateOfBirth(row.dateOfBirth)) return 'dateOfBirth must be a valid YYYY-MM-DD date';
  return null;
}

exports.handler = async (event) => {
  try {
    await connectDB();
    const authUser = await requireAuth(event, 'members');
    const params = event.queryStringParameters || {};

    if (event.httpMethod === 'GET' && params.id) {
      const member = await Member.findById(params.id);
      if (!member) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
      assertBranchAccess(authUser, member.branch);
      return { statusCode: 200, body: JSON.stringify(member) };
    }

    if (event.httpMethod === 'GET') {
      const query =
        authUser.role === 'national_admin' ? {} : { branch: { $in: authUser.branches } };

      if (params.branchId) {
        assertBranchAccess(authUser, params.branchId);
        query.branch = params.branchId;
      }
      if (params.status) query.status = params.status;
      if (params.departmentId) query.departments = params.departmentId;
      if (params.q) {
        const needle = params.q.trim();
        if (needle) {
          const terms = needle.split(/\s+/).filter(Boolean);
          query.$and = terms.map((term) => {
            const rx = new RegExp(escapeRegex(term), 'i');
            return { $or: [{ firstName: rx }, { lastName: rx }, { phone: rx }] };
          });
          if (/^[a-f\d]{24}$/i.test(needle)) query._id = needle;
        }
      }

      const members = await Member.find(query)
        .sort({ lastName: 1, firstName: 1 })
        .limit(params.branchId ? 5000 : 200)
        .lean();
      return { statusCode: 200, body: JSON.stringify(members) };
    }

    if (event.httpMethod === 'POST') {
      const payload = JSON.parse(event.body || '{}');
      if (params.import === 'true') {
        if (!payload.branch || !Array.isArray(payload.rows) || payload.rows.length < 1 || payload.rows.length > 500) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Choose a branch and upload between 1 and 500 member rows' }) };
        }
        assertBranchAccess(authUser, payload.branch);
        const invalidRow = payload.rows.findIndex((row) => importRowError(row));
        if (invalidRow !== -1) {
          const row = payload.rows[invalidRow];
          return {
            statusCode: 400,
            body: JSON.stringify({ error: `Row ${row?.sourceLine || invalidRow + 2}: ${importRowError(row)}` }),
          };
        }
        const operationIds = new Set();
        for (let index = 0; index < payload.rows.length; index++) {
          const operationId = payload.rows[index].clientOperationId;
          if (typeof operationId !== 'string' || !operationId || operationId.length > 100 || operationIds.has(operationId)) {
            return { statusCode: 400, body: JSON.stringify({ error: `Row ${payload.rows[index].sourceLine || index + 2}: invalid import operation ID` }) };
          }
          operationIds.add(operationId);
        }

        const existingMembers = await Member.find({ branch: payload.branch }).select('email phone').lean();
        const emails = new Set(existingMembers.map((member) => normalizeEmail(member.email)).filter(Boolean));
        const phones = new Set(existingMembers.map((member) => normalizePhone(member.phone)).filter(Boolean));
        const importedOperations = new Set((await Member.find({
          clientOperationId: { $in: [...operationIds] },
        }).select('clientOperationId').lean()).map((member) => member.clientOperationId));
        const importEmails = new Set();
        const importPhones = new Set();
        const newMembers = [];
        const skipped = [];

        for (let index = 0; index < payload.rows.length; index++) {
          const row = payload.rows[index];
          if (importedOperations.has(row.clientOperationId)) {
            skipped.push({ row: row.sourceLine || index + 2, reason: 'This import row was already processed' });
            continue;
          }
          const email = normalizeEmail(row.email);
          const phone = normalizePhone(row.phone);
          const duplicate = email ? emails.has(email) || importEmails.has(email)
            : phone ? phones.has(phone) || importPhones.has(phone)
              : false;
          if (duplicate) {
            skipped.push({ row: row.sourceLine || index + 2, reason: 'Matching email or phone already exists in this branch' });
            continue;
          }
          const member = {
            branch: payload.branch,
            clientOperationId: row.clientOperationId,
            firstName: row.firstName.trim(),
            lastName: row.lastName.trim(),
            status: row.status || 'member',
          };
          for (const field of ['phone', 'email', 'dateOfBirth', 'address', 'occupation']) {
            if (typeof row[field] === 'string' && row[field].trim()) {
              member[field] = field === 'email' ? row[field].trim().toLowerCase() : row[field].trim();
            }
          }
          newMembers.push(member);
          if (email) importEmails.add(email);
          if (phone) importPhones.add(phone);
        }

        const created = [];
        for (const member of newMembers) {
          try {
            created.push(await Member.create(member));
          } catch (error) {
            if (error.code !== 11000 || !member.clientOperationId) throw error;
            const existing = await Member.findOne({ clientOperationId: member.clientOperationId }).lean();
            if (!existing) throw error;
            skipped.push({
              row: payload.rows.find((row) => row.clientOperationId === member.clientOperationId)?.sourceLine || 0,
              reason: 'This import row was already processed',
            });
          }
        }
        return {
          statusCode: 201,
          body: JSON.stringify({ created: created.length, members: created, skipped }),
        };
      }
      if (!payload.branch || !payload.firstName || !payload.lastName) {
        return {
          statusCode: 400,
          body: JSON.stringify({ error: 'branch, firstName, and lastName are required' }),
        };
      }
      if (payload.dateOfBirth && !validDateOfBirth(payload.dateOfBirth)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'dateOfBirth must be a valid YYYY-MM-DD date' }) };
      }
      assertBranchAccess(authUser, payload.branch);
      if (payload.clientOperationId) {
        const existing = await Member.findOne({ clientOperationId: payload.clientOperationId });
        if (existing) {
          assertBranchAccess(authUser, existing.branch);
          return { statusCode: 200, body: JSON.stringify(existing) };
        }
      }
      const allowed = [
        'firstName', 'lastName', 'phone', 'email', 'dateOfBirth', 'address', 'occupation', 'status',
        'household', 'joinedAt', 'lastAttendedAt', 'departments', 'isChild', 'authorizedGuardians', 'medicalNotes',
      ];
      const fields = {
        branch: payload.branch,
        ...(payload.clientOperationId ? { clientOperationId: payload.clientOperationId } : {}),
      };
      for (const key of allowed) {
        if (key in payload) fields[key] = key === 'dateOfBirth' && payload[key] === '' ? null : payload[key];
      }
      const member = await Member.create(fields);
      return { statusCode: 201, body: JSON.stringify(member) };
    }

    if (event.httpMethod === 'PATCH' && params.id) {
      const existing = await Member.findById(params.id);
      if (!existing) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
      assertBranchAccess(authUser, existing.branch);

      const updates = JSON.parse(event.body || '{}');
      if ('dateOfBirth' in updates && updates.dateOfBirth !== '' && !validDateOfBirth(updates.dateOfBirth)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'dateOfBirth must be a valid YYYY-MM-DD date' }) };
      }
      if ('email' in updates && updates.email &&
          (typeof updates.email !== 'string' || updates.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(updates.email.trim()))) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Enter a valid email address' }) };
      }
      if ('address' in updates && (typeof updates.address !== 'string' || updates.address.length > 240)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Address must be 240 characters or fewer' }) };
      }
      if ('occupation' in updates && (typeof updates.occupation !== 'string' || updates.occupation.length > 120)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Occupation must be 120 characters or fewer' }) };
      }
      const allowed = [
        'firstName', 'lastName', 'phone', 'email', 'status', 'household',
        'dateOfBirth', 'address', 'occupation',
        'joinedAt', 'lastAttendedAt', 'departments',
        'isChild', 'authorizedGuardians', 'medicalNotes',
      ];
      const safeUpdates = {};
      for (const key of allowed) {
        if (key in updates) safeUpdates[key] = key === 'dateOfBirth' && updates[key] === '' ? null : updates[key];
      }

      const updateDoc = { $set: safeUpdates };

      // Branch transfer is handled separately from the plain-field
      // whitelist above, since it needs to also log a history entry —
      // a silent overwrite would lose which branch (and by extension,
      // in a global church, which country) a member came from.
      if (updates.branch && String(updates.branch) !== String(existing.branch)) {
        assertBranchAccess(authUser, updates.branch);
        updateDoc.$set.branch = updates.branch;
        updateDoc.$push = {
          transferHistory: { fromBranch: existing.branch, toBranch: updates.branch, transferredAt: new Date() },
        };
      }

      const member = await Member.findByIdAndUpdate(params.id, updateDoc, { new: true });
      return { statusCode: 200, body: JSON.stringify(member) };
    }

    if (event.httpMethod === 'DELETE' && params.id) {
      const existing = await Member.findById(params.id);
      if (!existing) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
      assertBranchAccess(authUser, existing.branch);
      await Member.findByIdAndDelete(params.id);
      return { statusCode: 200, body: JSON.stringify({ success: true }) };
    }

    return { statusCode: 405, body: 'Method not allowed' };
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('members error:', err);
    return {
      statusCode: err.statusCode || 500,
      body: JSON.stringify({ error: err.statusCode ? err.message : 'Something went wrong. Please try again.' }),
    };
  }
};
