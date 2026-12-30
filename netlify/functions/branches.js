const Member = require('./models/Member');
const { classify } = require('./lib/errors');
const { connectDB } = require('./lib/db');
const { requireAuth, assertBranchAccess } = require('./lib/auth');
const { getChurchId } = require('./lib/church');
const Branch = require('./models/Branch');
const Territory = require('./models/Territory');
const mongoose = require('mongoose');

exports.handler = async (event) => {
  try {
    await connectDB();
    const authUser = await requireAuth(event, 'branches');
    const params = event.queryStringParameters || {};

    if (event.httpMethod === 'GET') {
      // national_admin sees all branches; everyone else sees only their scope
      const query =
        authUser.role === 'national_admin'
          ? {}
          : { _id: { $in: authUser.branches } };
      const branches = await Branch.find(query).sort({ name: 1 });
      return { statusCode: 200, body: JSON.stringify(branches) };
    }

    if (event.httpMethod === 'POST') {
      // Only national_admin can create a new branch/fellowship
      if (authUser.role !== 'national_admin') {
        return {
          statusCode: 403,
          body: JSON.stringify({ error: 'Only national admins can add a branch or fellowship' }),
        };
      }
      const payload = JSON.parse(event.body || '{}');
      const name = typeof payload.name === 'string' ? payload.name.trim() : '';
      if (!name || name.length > 120 || !['branch', 'fellowship'].includes(payload.type)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Enter a branch name (up to 120 characters) and a valid type' }) };
      }
      if (payload.status && !['active', 'pending', 'inactive'].includes(payload.status)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Invalid branch status' }) };
      }
      if (payload.clientOperationId) {
        const existing = await Branch.findOne({ clientOperationId: payload.clientOperationId });
        if (existing) return { statusCode: 200, body: JSON.stringify(existing) };
      }
      const branch = await Branch.create({
        church: await getChurchId(),
        name,
        type: payload.type,
        address: typeof payload.address === 'string' ? payload.address.trim() : '',
        status: payload.status || 'pending',
        clientOperationId: typeof payload.clientOperationId === 'string' ? payload.clientOperationId : undefined,
      });
      return { statusCode: 201, body: JSON.stringify(branch) };
    }

    if (event.httpMethod === 'PATCH' && params.id) {
      const existing = await Branch.findById(params.id);
      if (!existing) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
      if (!['national_admin', 'branch_admin'].includes(authUser.role)) {
        return { statusCode: 403, body: JSON.stringify({ error: 'Only an admin can modify a branch' }) };
      }
      assertBranchAccess(authUser, existing._id);

      const updates = JSON.parse(event.body || '{}');
      if ('territory' in updates && updates.territory) {
        if (!mongoose.Types.ObjectId.isValid(updates.territory)) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Invalid territory id' }) };
        }
        const territory = await Territory.findOne({ _id: updates.territory, church: existing.church }).select('_id');
        if (!territory) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Territory was not found in this church' }) };
        }
      }
      const allowed = [
        'name', 'type', 'address', 'serviceTimes', 'timeZone', 'status',
        'logoUrl', 'brandColors', 'atRiskWeeksThreshold', 'territory',
      ];
      const safeUpdates = {};
      for (const key of allowed) if (key in updates) safeUpdates[key] = updates[key];

      const branch = await Branch.findByIdAndUpdate(params.id, safeUpdates, { new: true });
      return { statusCode: 200, body: JSON.stringify(branch) };
    }

    if (event.httpMethod === 'DELETE' && params.id) {
      if (authUser.role !== 'national_admin') {
        return { statusCode: 403, body: JSON.stringify({ error: 'Only national admins can delete a branch' }) };
      }
      const existing = await Branch.findById(params.id);
      if (!existing) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
      if (existing.identityKey === 'primary') {
        return { statusCode: 409, body: JSON.stringify({ error: 'The primary branch is part of this church identity and cannot be deleted' }) };
      }
      if (await Member.exists({ branch: params.id })) {
        return { statusCode: 409, body: JSON.stringify({ error: 'Move this branch\u2019s members to another branch before deleting it' }) };
      }
      await Branch.findByIdAndDelete(params.id);
      return { statusCode: 200, body: JSON.stringify({ success: true }) };
    }

    return { statusCode: 405, body: 'Method not allowed' };
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('branches error:', err);
    return {
      statusCode: err.statusCode || 500,
      body: JSON.stringify({ error: err.statusCode ? err.message : 'Something went wrong. Please try again.' }),
    };
  }
};
