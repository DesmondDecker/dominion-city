const mongoose = require('mongoose');
const { connectDB } = require('./lib/db');
const { requireAuth } = require('./lib/auth');
const User = require('./models/User');
const OpsEvent = require('./models/OpsEvent');

// Only emails listed in DEVELOPER_EMAILS; being a church admin is not enough.
exports.handler = async (event) => {
  try {
    await connectDB();
    const { userId } = await requireAuth(event);
    const user = await User.findById(userId).select('email').lean();
    const allowed = (process.env.DEVELOPER_EMAILS || '').toLowerCase().split(',').map((v) => v.trim()).filter(Boolean);
    if (!user || !allowed.includes(String(user.email).toLowerCase())) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
    const started = Date.now();
    await mongoose.connection.db.admin().ping();
    const databaseMs = Date.now() - started;
    const since = { $gte: new Date(Date.now() - 7 * 86400000) };
    const group = (kind, extra) => OpsEvent.aggregate([
      { $match: { kind, createdAt: since, ...extra } },
      { $group: { _id: { source: '$source', name: '$name' }, count: { $sum: 1 }, average: { $avg: '$value' }, last: { $max: '$createdAt' } } },
      { $sort: kind === 'error' ? { last: -1 } : { average: -1 } },
      { $limit: 30 },
    ]);
    const [errors, screens] = await Promise.all([group('error'), group('metric', { name: { $in: ['route_ready', 'api'] } })]);
    return { statusCode: 200, headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify({ databaseMs, errors, screens }) };
  } catch (err) {
    if (!err.statusCode) console.error('developer error:', err.name);
    return { statusCode: err.statusCode || 500, body: JSON.stringify({ error: 'Could not load monitoring' }) };
  }
};
