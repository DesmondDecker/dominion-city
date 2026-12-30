require('./env');
const jwt = require('jsonwebtoken');

const mongoose = require('mongoose');
const { can } = require('./permissions');

function deny(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

// The token proves who signed in; the database says what they may do now.
async function requireAuth(event, resource) {
  const claims = verifyToken(event);
  let auth = claims;
  // Unit tests with mocked models have no database.
  if (mongoose.connection.readyState === 1 || process.env.NODE_ENV !== 'test') {
    const User = require('../models/User');
    const user = await User.findById(claims.userId).select('role branches departments territories active tokenVersion').lean();
    if (!user && process.env.NODE_ENV !== 'test') throw deny(401, 'This account no longer exists');
    if (user) {
      if (user.active === false) throw deny(401, 'This account has been deactivated');
      if ((user.tokenVersion || 0) !== (claims.tv || 0)) throw deny(401, 'Please sign in again');
      auth = { ...claims, role: user.role, branches: (user.branches || []).map(String),
        departments: (user.departments || []).map(String), territories: (user.territories || []).map(String) };
    }
  }
  if (resource && !can(auth.role, resource, event.httpMethod)) throw deny(403, 'Your role does not allow this');
  return auth;
}

function verifyToken(event) {
  const header = event.headers.authorization || event.headers.Authorization;
  if (!header || !header.startsWith('Bearer ')) {
    const err = new Error('Missing or invalid Authorization header');
    err.statusCode = 401;
    throw err;
  }
  const token = header.slice('Bearer '.length);
  try {
    return jwt.verify(token, process.env.JWT_SECRET);
    // returns { userId, role, branches, departments }
  } catch (e) {
    const err = new Error('Invalid or expired token');
    err.statusCode = 401;
    throw err;
  }
}

// Throws if the user's scope doesn't include the given branchId,
// unless they're a national_admin (full access).
function assertBranchAccess(authUser, branchId) {
  if (authUser.role === 'national_admin') return;
  const allowed = (authUser.branches || []).map(String).includes(String(branchId));
  if (!allowed) {
    const err = new Error('Not authorized for this branch');
    err.statusCode = 403;
    throw err;
  }
}

// Same idea, for territory-scoped access (a territory_admin overseeing
// a Country/Region rather than a single branch).
function assertTerritoryAccess(authUser, territoryId) {
  if (authUser.role === 'national_admin') return;
  const allowed = (authUser.territories || []).map(String).includes(String(territoryId));
  if (!allowed) {
    const err = new Error('Not authorized for this territory');
    err.statusCode = 403;
    throw err;
  }
}

module.exports = { requireAuth, assertBranchAccess, assertTerritoryAccess };
