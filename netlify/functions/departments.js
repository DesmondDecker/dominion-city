const { classify } = require('./lib/errors');
const { connectDB } = require('./lib/db');
const { requireAuth, assertBranchAccess } = require('./lib/auth');
const { getChurchId } = require('./lib/church');
const Department = require('./models/Department');
const Branch = require('./models/Branch');
const mongoose = require('mongoose');

function canAccessDepartment(authUser, dept) {
  if (authUser.role === 'national_admin') return true;
  if (dept.scope === 'national') return true;
  const mine = (authUser.branches || []).map(String);
  return dept.branch && mine.includes(String(dept.branch));
}

exports.handler = async (event) => {
  try {
    await connectDB();
    const authUser = await requireAuth(event, 'departments');
    const params = event.queryStringParameters || {};

    if (event.httpMethod === 'GET' && params.id) {
      const dept = await Department.findById(params.id);
      if (!dept) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
      if (!canAccessDepartment(authUser, dept)) {
        return { statusCode: 403, body: JSON.stringify({ error: 'Not authorized for this department' }) };
      }
      return { statusCode: 200, body: JSON.stringify(dept) };
    }

    if (event.httpMethod === 'GET') {
      const query =
        authUser.role === 'national_admin'
          ? {}
          : { $or: [{ scope: 'national' }, { branch: { $in: authUser.branches || [] } }] };
      const departments = await Department.find(query).sort({ name: 1 });
      return { statusCode: 200, body: JSON.stringify(departments) };
    }

    if (event.httpMethod === 'POST') {
      const payload = JSON.parse(event.body || '{}');
      const name = typeof payload.name === 'string' ? payload.name.trim() : '';
      const scope = payload.scope || 'branch';
      if (!name || name.length > 120 || !['branch', 'national'].includes(scope)) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Enter a department name (up to 120 characters) and a valid scope' }) };
      }
      if (scope === 'national' && authUser.role !== 'national_admin') {
        return { statusCode: 403, body: JSON.stringify({ error: 'Only a national admin can create a national department' }) };
      }
      const church = await getChurchId();
      let branch = null;
      if (scope === 'branch') {
        if (!payload.branch || !mongoose.Types.ObjectId.isValid(payload.branch)) {
          return { statusCode: 400, body: JSON.stringify({ error: 'branch is required for a branch-scoped department' }) };
        }
        branch = await Branch.findOne({ _id: payload.branch, church }).select('_id');
        if (!branch) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Branch was not found in this church' }) };
        }
        assertBranchAccess(authUser, branch._id);
      }
      const departmentPayload = {
        church,
        name,
        scope,
        branch: branch?._id || null,
        description: typeof payload.description === 'string' ? payload.description.trim() : '',
      };
      for (const key of ['headUser', 'defaultMeeting', 'joinPolicy', 'parentDepartment', 'trackOutreachContacts', 'stableKey']) {
        if (key in payload) departmentPayload[key] = payload[key];
      }
      if (departmentPayload.stableKey) {
        const stableLookup = scope === 'national'
          ? { church, scope: 'national', stableKey: departmentPayload.stableKey }
          : { church, branch: branch._id, stableKey: departmentPayload.stableKey };
        const existingStable = await Department.findOne(stableLookup);
        if (existingStable) return { statusCode: 200, body: JSON.stringify(existingStable) };
      }
      const dept = await Department.create(departmentPayload);
      return { statusCode: 201, body: JSON.stringify(dept) };
    }

    if (event.httpMethod === 'PATCH' && params.id) {
      const existing = await Department.findById(params.id);
      if (!existing) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
      if (existing.scope === 'national') {
        if (authUser.role !== 'national_admin') {
          return { statusCode: 403, body: JSON.stringify({ error: 'Only a national admin can modify a national department' }) };
        }
      } else if (
        authUser.role !== 'national_admin' &&
        !(
          (
            authUser.role === 'branch_admin' &&
            (authUser.branches || []).map(String).includes(String(existing.branch))
          ) ||
          (
            authUser.role === 'department_head' &&
            (authUser.departments || []).map(String).includes(String(existing._id))
          )
        )
      ) {
        return { statusCode: 403, body: JSON.stringify({ error: 'Not authorized to modify this department' }) };
      }
      const updates = JSON.parse(event.body || '{}');
      const allowed = ['name', 'description', 'headUser', 'defaultMeeting', 'joinPolicy', 'parentDepartment', 'trackOutreachContacts'];
      const safeUpdates = {};
      for (const key of allowed) if (key in updates) safeUpdates[key] = updates[key];

      const dept = await Department.findByIdAndUpdate(params.id, safeUpdates, { new: true });
      return { statusCode: 200, body: JSON.stringify(dept) };
    }

    if (event.httpMethod === 'DELETE' && params.id) {
      const existing = await Department.findById(params.id);
      if (!existing) return { statusCode: 404, body: JSON.stringify({ error: 'Not found' }) };
      if (existing.scope === 'national') {
        if (authUser.role !== 'national_admin') {
          return { statusCode: 403, body: JSON.stringify({ error: 'Only a national admin can delete a national department' }) };
        }
      } else if (
        authUser.role !== 'national_admin' &&
        !(
          (
            authUser.role === 'branch_admin' &&
            (authUser.branches || []).map(String).includes(String(existing.branch))
          ) ||
          (
            authUser.role === 'department_head' &&
            (authUser.departments || []).map(String).includes(String(existing._id))
          )
        )
      ) {
        return { statusCode: 403, body: JSON.stringify({ error: 'Not authorized to delete this department' }) };
      }
      if (existing.stableKey) {
        return { statusCode: 409, body: JSON.stringify({ error: 'Standard departments are fixed and cannot be deleted' }) };
      }
      await Department.findByIdAndDelete(params.id);
      return { statusCode: 200, body: JSON.stringify({ success: true }) };
    }

    return { statusCode: 405, body: 'Method not allowed' };
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('departments error:', err);
    return {
      statusCode: err.statusCode || 500,
      body: JSON.stringify({ error: err.statusCode ? err.message : 'Something went wrong. Please try again.' }),
    };
  }
};
