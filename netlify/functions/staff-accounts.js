const crypto = require('crypto');
const { classify } = require('./lib/errors');
const { connectDB } = require('./lib/db');
const { requireAuth } = require('./lib/auth');
const User = require('./models/User');

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const reply = (statusCode, body) => ({ statusCode, headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });

// National admins manage everyone else. Branch admins manage non-admins wholly inside their branches.
function manages(actor, target) {
  if (String(target._id) === String(actor.userId)) return false;
  if (actor.role === 'national_admin') return true;
  if (actor.role !== 'branch_admin' || /_admin$/.test(target.role)) return false;
  const mine = (actor.branches || []).map(String);
  return target.branches.length > 0 && target.branches.every((b) => mine.includes(String(b)));
}

exports.handler = async (event) => {
  try {
    await connectDB();
    const actor = await requireAuth(event, 'staff-accounts');
    if (!['national_admin', 'branch_admin'].includes(actor.role)) return reply(403, { error: 'Admins only' });

    if (event.httpMethod === 'GET') {
      const users = await User.find().select('name email role branches active lastLoginAt').sort({ name: 1 }).lean();
      return reply(200, users.filter((u) => manages(actor, u)));
    }
    if (event.httpMethod === 'PATCH') {
      const { userId, action } = JSON.parse(event.body || '{}');
      const target = await User.findById(String(userId));
      if (!target || !manages(actor, target)) return reply(404, { error: 'Account not found' });
      let code;
      if (action === 'deactivate' || action === 'activate') {
        target.active = action === 'activate';
        target.tokenVersion = (target.tokenVersion || 0) + 1;
        target.resetCodeHash = undefined;
      } else if (action === 'sign-out') {
        target.tokenVersion = (target.tokenVersion || 0) + 1;
      } else if (action === 'reset-code') {
        code = crypto.randomBytes(8).toString('hex');
        target.resetCodeHash = sha(code);
        target.resetExpiresAt = new Date(Date.now() + 3600000);
      } else {
        return reply(400, { error: 'Unknown action' });
      }
      await target.save();
      return reply(200, { active: target.active, code });
    }
    return reply(405, { error: 'Method not allowed' });
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('staff-accounts error:', err.name);
    return reply(err.statusCode || 500, { error: err.statusCode ? err.message : 'Something went wrong. Please try again.' });
  }
};
