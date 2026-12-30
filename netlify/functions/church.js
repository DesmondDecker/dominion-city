const { classify } = require('./lib/errors');
const { connectDB } = require('./lib/db');
const { requireAuth } = require('./lib/auth');
const { getOrCreateChurch } = require('./lib/church');
const Church = require('./models/Church');

exports.handler = async (event) => {
  try {
    await connectDB();
    const authUser = await requireAuth(event, 'church');

    if (event.httpMethod === 'GET') {
      const church = await getOrCreateChurch();
      return { statusCode: 200, body: JSON.stringify(church) };
    }

    if (event.httpMethod === 'PATCH') {
      if (authUser.role !== 'national_admin') {
        return { statusCode: 403, body: JSON.stringify({ error: 'Only a national admin can update church settings' }) };
      }
      const church = await getOrCreateChurch();
      const updates = JSON.parse(event.body || '{}');
      const allowed = [
        'name', 'legalName', 'website', 'country', 'region', 'address',
        'logoUrl', 'faviconUrl', 'brandColors', 'defaultSettings', 'funds', 'eventCategories',
      ];
      const safeUpdates = {};
      for (const key of allowed) if (key in updates) safeUpdates[key] = updates[key];
      if ('name' in safeUpdates) {
        safeUpdates.name = typeof safeUpdates.name === 'string' ? safeUpdates.name.trim() : '';
        if (!safeUpdates.name || safeUpdates.name.length > 120) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Church name is required (up to 120 characters)' }) };
        }
      }

      const updated = await Church.findByIdAndUpdate(church._id, safeUpdates, { new: true });
      return { statusCode: 200, body: JSON.stringify(updated) };
    }

    return { statusCode: 405, body: 'Method not allowed' };
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('church error:', err);
    return {
      statusCode: err.statusCode || 500,
      body: JSON.stringify({ error: err.statusCode ? err.message : 'Something went wrong. Please try again.' }),
    };
  }
};
