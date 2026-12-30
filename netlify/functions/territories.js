const { classify } = require('./lib/errors');
const { connectDB } = require('./lib/db');
const { requireAuth, assertTerritoryAccess } = require('./lib/auth');
const { getChurchId } = require('./lib/church');
const Territory = require('./models/Territory');
const mongoose = require('mongoose');

const PARENT_TYPES = {
  country: ['continent'],
  region: ['country'],
};

async function validateParent(parentId, type, churchId, currentId) {
  if (!parentId) return null;
  if (!mongoose.Types.ObjectId.isValid(parentId)) {
    const err = new Error('parentTerritory is invalid');
    err.statusCode = 400;
    throw err;
  }
  if (!PARENT_TYPES[type]) {
    const err = new Error('Continents cannot have a parent territory');
    err.statusCode = 400;
    throw err;
  }

  const parent = await Territory.findById(parentId);
  if (!parent || String(parent.church) !== String(churchId)) {
    const err = new Error('Parent territory was not found in this church');
    err.statusCode = 400;
    throw err;
  }
  if (!PARENT_TYPES[type].includes(parent.type)) {
    const err = new Error(`${type} territories must be nested under ${PARENT_TYPES[type].join(' or ')}`);
    err.statusCode = 400;
    throw err;
  }

  const visited = new Set();
  let ancestor = parent;
  while (ancestor) {
    const ancestorId = String(ancestor._id);
    if (ancestorId === String(currentId)) {
      const err = new Error('A territory cannot be nested under itself or one of its descendants');
      err.statusCode = 400;
      throw err;
    }
    if (visited.has(ancestorId)) break;
    visited.add(ancestorId);
    ancestor = ancestor.parentTerritory
      ? await Territory.findById(ancestor.parentTerritory).select('_id parentTerritory')
      : null;
  }

  return parent._id;
}

exports.handler = async (event) => {
  try {
    await connectDB();
    const authUser = await requireAuth(event, 'territories');
    const params = event.queryStringParameters || {};

    if (event.httpMethod === 'GET' && params.id) {
      if (!mongoose.Types.ObjectId.isValid(params.id)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Invalid territory id' }) };
      }
      const territory = await Territory.findById(params.id);
      if (!territory) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
      assertTerritoryAccess(authUser, territory._id);
      return { statusCode: 200, body: JSON.stringify(territory) };
    }

    if (event.httpMethod === 'GET') {
      // The whole tree is returned flat — small dataset (continents/
      // countries/regions, not branches), client builds the hierarchy
      // from parentTerritory.
      const query =
        authUser.role === 'national_admin' ? {} : { _id: { $in: authUser.territories || [] } };
      const territories = await Territory.find(query).sort({ type: 1, name: 1 });
      return { statusCode: 200, body: JSON.stringify(territories) };
    }

    if (event.httpMethod === 'POST') {
      if (authUser.role !== 'national_admin') {
        return { statusCode: 403, body: JSON.stringify({ error: 'Only a national admin can add a territory' }) };
      }
      const payload = JSON.parse(event.body || '{}');
      payload.name = typeof payload.name === 'string' ? payload.name.trim() : '';
      if (!payload.name || payload.name.length > 120 || !['continent', 'country', 'region'].includes(payload.type)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Enter a territory name (up to 120 characters) and a valid type' }) };
      }
      const churchId = await getChurchId();
      const parentTerritory = await validateParent(payload.parentTerritory, payload.type, churchId);
      const territory = await Territory.create({
        name: payload.name,
        type: payload.type,
        church: churchId,
        parentTerritory,
      });
      return { statusCode: 201, body: JSON.stringify(territory) };
    }

    if (event.httpMethod === 'PATCH' && params.id) {
      if (!mongoose.Types.ObjectId.isValid(params.id)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Invalid territory id' }) };
      }
      const existing = await Territory.findById(params.id);
      if (!existing) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
      assertTerritoryAccess(authUser, existing._id);
      const updates = JSON.parse(event.body || '{}');
      const allowed = ['name', 'parentTerritory', 'territoryAdmins'];
      const safeUpdates = {};
      for (const key of allowed) if (key in updates) safeUpdates[key] = updates[key];

      if ('name' in safeUpdates) {
        safeUpdates.name = typeof safeUpdates.name === 'string' ? safeUpdates.name.trim() : '';
        if (!safeUpdates.name || safeUpdates.name.length > 120) {
          return { statusCode: 400, body: JSON.stringify({ error: 'name must be between 1 and 120 characters' }) };
        }
      }
      if ('parentTerritory' in safeUpdates) {
        safeUpdates.parentTerritory = await validateParent(
          safeUpdates.parentTerritory,
          existing.type,
          existing.church,
          existing._id
        );
      }

      const territory = await Territory.findByIdAndUpdate(params.id, safeUpdates, { new: true });
      return { statusCode: 200, body: JSON.stringify(territory) };
    }

    return { statusCode: 405, body: 'Method not allowed' };
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('territories error:', err);
    return {
      statusCode: err.statusCode || 500,
      body: JSON.stringify({ error: err.statusCode ? err.message : 'Something went wrong. Please try again.' }),
    };
  }
};
