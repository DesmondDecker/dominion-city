require('./lib/env');
const { classify } = require('./lib/errors');
const { connectDB } = require('./lib/db');
const { requireAuth, assertBranchAccess } = require('./lib/auth');
const Member = require('./models/Member');
const VisitorRegistration = require('./models/VisitorRegistration');

const MANAGER_ROLES = ['national_admin', 'branch_admin'];

function response(statusCode, body) {
  return {
    statusCode,
    headers: { 'Cache-Control': 'private, no-store, max-age=0', Pragma: 'no-cache' },
    body: JSON.stringify(body),
  };
}

exports.handler = async (event) => {
  try {
    await connectDB();
    const authUser = await requireAuth(event, 'visitor-registrations');
    if (!MANAGER_ROLES.includes(authUser.role)) {
      return response(403, { error: 'Only church administrators can manage visitor registrations' });
    }
    const params = event.queryStringParameters || {};

    if (event.httpMethod === 'GET') {
      const status = params.status || 'pending';
      if (!['pending', 'approved', 'declined', 'all'].includes(status)) {
        return response(400, { error: 'Choose a valid registration status' });
      }

      const query = authUser.role === 'national_admin'
        ? {}
        : { branch: { $in: authUser.branches || [] } };
      if (params.branchId) {
        assertBranchAccess(authUser, params.branchId);
        query.branch = params.branchId;
      }
      if (status !== 'all') query.status = status;

      const registrations = await VisitorRegistration.find(query)
        .populate('branch', 'name')
        .sort({ createdAt: -1 })
        .limit(200)
        .lean();
      return response(200, registrations);
    }

    if (event.httpMethod === 'PATCH' && params.id) {
      const registration = await VisitorRegistration.findById(params.id);
      if (!registration) return response(404, { error: 'Visitor registration not found' });
      assertBranchAccess(authUser, registration.branch);

      const payload = JSON.parse(event.body || '{}');
      if (!['approve', 'decline'].includes(payload.action)) {
        return response(400, { error: 'Choose approve or decline' });
      }
      if (registration.status === 'approved' && payload.action === 'approve') {
        const member = registration.convertedMember
          ? await Member.findById(registration.convertedMember).lean()
          : null;
        return response(200, { registration, member });
      }
      if (registration.status === 'declined' && payload.action === 'decline') {
        return response(200, { registration });
      }
      if (registration.status !== 'pending') {
        return response(409, { error: 'This registration has already been reviewed' });
      }

      if (payload.action === 'decline') {
        const updated = await VisitorRegistration.findOneAndUpdate(
          { _id: registration._id, status: 'pending' },
          {
            $set: { status: 'declined', reviewedBy: authUser.userId, reviewedAt: new Date() },
          },
          { new: true }
        );
        if (!updated) return response(409, { error: 'This registration has already been reviewed' });
        return response(200, { registration: updated });
      }

      const clientOperationId = `visitor-registration-${registration._id}`;
      let member = await Member.findOne({ clientOperationId });
      let createdMember = false;
      if (!member) {
        try {
          member = await Member.create({
            clientOperationId,
            branch: registration.branch,
            firstName: registration.firstName,
            lastName: registration.lastName,
            phone: registration.phone,
            email: registration.email,
            status: 'visitor',
            visitorContactPreference: registration.contactPreference,
            visitorContactConsentAt: registration.contactConsentAt,
          });
          createdMember = true;
        } catch (error) {
          if (error.code !== 11000) throw error;
          member = await Member.findOne({ clientOperationId });
          if (!member) throw error;
        }
      }

      const updated = await VisitorRegistration.findOneAndUpdate(
        { _id: registration._id, status: 'pending' },
        {
          $set: {
            status: 'approved',
            convertedMember: member._id,
            reviewedBy: authUser.userId,
            reviewedAt: new Date(),
          },
        },
        { new: true }
      );
      if (!updated) {
        const latest = await VisitorRegistration.findById(registration._id);
        if (latest?.status === 'approved') {
          return response(200, { registration: latest, member });
        }
        if (latest?.status === 'declined' && createdMember) {
          await Member.deleteOne({ _id: member._id, clientOperationId });
        }
        return response(409, { error: 'This registration has already been reviewed' });
      }
      return response(200, { registration: updated, member });
    }

    return response(405, { error: 'Method not allowed' });
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('visitor-registrations error:', err);
    return response(err.statusCode || 500, {
      error: err.statusCode ? err.message : 'Something went wrong. Please try again.',
    });
  }
};
