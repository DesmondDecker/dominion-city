const { classify } = require('./lib/errors');
const crypto = require('crypto');
const { connectDB } = require('./lib/db');
const { requireAuth, assertBranchAccess } = require('./lib/auth');
const { getChurchId } = require('./lib/church');
const StaffInvite = require('./models/StaffInvite');

const INVITE_EXPIRY_DAYS = 7;
const INVITE_ROLES = [
  'national_admin',
  'territory_admin',
  'branch_admin',
  'fellowship_leader',
  'department_head',
  'campus_staff',
  'checkin_volunteer',
];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateInviteCode() {
  let code = '';
  while (code.length < 8) {
    const byte = crypto.randomBytes(1)[0];
    if (byte < 256 - (256 % INVITE_CODE_ALPHABET.length)) {
      code += INVITE_CODE_ALPHABET[byte % INVITE_CODE_ALPHABET.length];
    }
  }
  return code;
}

async function createUniqueInviteCode() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = generateInviteCode();
    const existing = await StaffInvite.findOne({ code }).select('_id');
    if (!existing) return code;
  }
  throw new Error('Could not generate a unique invite code');
}

exports.handler = async (event) => {
  try {
    await connectDB();
    const authUser = await requireAuth(event, 'staff-invites');

    if (event.httpMethod === 'GET') {
      if (!['national_admin', 'territory_admin', 'branch_admin'].includes(authUser.role)) {
        return { statusCode: 403, body: JSON.stringify({ error: 'Only an admin can view pending invites' }) };
      }
      const query =
        authUser.role === 'national_admin'
          ? { acceptedAt: { $exists: false } }
          : {
              // Codes grant the invited role, so only show invites entirely within the viewer's authority.
              acceptedAt: { $exists: false },
              role: { $nin: ['national_admin', 'territory_admin'] },
              branches: { $in: authUser.branches || [], $not: { $elemMatch: { $nin: authUser.branches || [] } } },
            };
      const invites = await StaffInvite.find(query).sort({ createdAt: -1 });
      return { statusCode: 200, body: JSON.stringify(invites) };
    }

    if (event.httpMethod === 'POST') {
      if (!['national_admin', 'branch_admin'].includes(authUser.role)) {
        return { statusCode: 403, body: JSON.stringify({ error: 'Only an admin can invite staff' }) };
      }

      const payload = JSON.parse(event.body || '{}');
      payload.name = typeof payload.name === 'string' ? payload.name.trim() : '';
      payload.email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
      if (!payload.email || !payload.name || !payload.role) {
        return { statusCode: 400, body: JSON.stringify({ error: 'email, name, and role are required' }) };
      }
      if (!EMAIL_PATTERN.test(payload.email)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Enter a valid email address' }) };
      }
      if (!INVITE_ROLES.includes(payload.role)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Invalid staff role' }) };
      }
      if (!payload.church) payload.church = await getChurchId();

      if (payload.role === 'national_admin' && authUser.role !== 'national_admin') {
        return { statusCode: 403, body: JSON.stringify({ error: 'Only a national admin can invite another national admin' }) };
      }
      if (authUser.role === 'branch_admin') {
        if (payload.role === 'territory_admin' || (payload.territories || []).length > 0) {
          return { statusCode: 403, body: JSON.stringify({ error: 'Branch admins cannot invite territory administrators' }) };
        }
        for (const branchId of payload.branches || []) assertBranchAccess(authUser, branchId);
      }

      const existingInvite = await StaffInvite.findOne({
        email: payload.email,
        acceptedAt: { $exists: false },
        expiresAt: { $gt: new Date() },
      }).select('_id');
      if (existingInvite) {
        return { statusCode: 409, body: JSON.stringify({ error: 'An active invite already exists for this email address' }) };
      }

      const code = await createUniqueInviteCode();
      const expiresAt = new Date(Date.now() + INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
      const invite = await StaffInvite.create({
        ...payload,
        code,
        invitedBy: authUser.userId,
        expiresAt,
      });

      return {
        statusCode: 201,
        body: JSON.stringify({ invite, code, delivery: 'manual' }),
      };
    }

    return { statusCode: 405, body: 'Method not allowed' };
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('staff-invites error:', err);
    return {
      statusCode: err.statusCode || 500,
      body: JSON.stringify({ error: err.statusCode ? err.message : 'Something went wrong. Please try again.' }),
    };
  }
};
