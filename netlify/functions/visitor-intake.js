require('./lib/env');
const { createHmac } = require('crypto');
const { classify } = require('./lib/errors');
const { connectDB } = require('./lib/db');
const Branch = require('./models/Branch');
const Church = require('./models/Church');
const VisitorRegistration = require('./models/VisitorRegistration');
const VisitorRegistrationRateLimit = require('./models/VisitorRegistrationRateLimit');

const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT = 5;

function response(statusCode, body) {
  return { statusCode, body: JSON.stringify(body) };
}

function invalidRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function getClientIp(event) {
  const headers = event.headers || {};
  return headers['x-nf-client-connection-ip'] ||
    headers['X-Nf-Client-Connection-Ip'] ||
    headers['cf-connecting-ip'] ||
    headers['CF-Connecting-IP'] ||
    event.requestContext?.identity?.sourceIp ||
    '';
}

async function enforceRateLimit(event) {
  const ip = String(getClientIp(event)).trim();
  if (!ip) return;

  const now = Date.now();
  const windowStart = Math.floor(now / RATE_WINDOW_MS) * RATE_WINDOW_MS;
  const fingerprint = createHmac('sha256', process.env.JWT_SECRET || 'visitor-registration-limit')
    .update(ip)
    .digest('hex');
  const windowKey = `${fingerprint}:${windowStart}`;
  const update = {
    $inc: { count: 1 },
    $setOnInsert: { expiresAt: new Date(windowStart + RATE_WINDOW_MS + RATE_WINDOW_MS) },
  };
  let counter;
  try {
    counter = await VisitorRegistrationRateLimit.findOneAndUpdate(
      { windowKey },
      update,
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
  } catch (error) {
    if (error.code !== 11000) throw error;
    counter = await VisitorRegistrationRateLimit.findOneAndUpdate(
      { windowKey },
      { $inc: { count: 1 } },
      { new: true }
    ).lean();
  }
  if (counter.count > RATE_LIMIT) {
    throw Object.assign(new Error('Too many registration attempts. Please try again later.'), { statusCode: 429 });
  }
}

function validatePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalidRequest('Enter your visitor details and try again');
  }
  if (String(payload.website || '').trim()) throw invalidRequest('Invalid registration request');
  if (typeof payload.submissionId !== 'string' || !/^[\w-]{16,80}$/.test(payload.submissionId)) {
    throw invalidRequest('Refresh the form and try again');
  }
  if (typeof payload.firstName !== 'string' || !payload.firstName.trim() || payload.firstName.trim().length > 120 ||
      typeof payload.lastName !== 'string' || !payload.lastName.trim() || payload.lastName.trim().length > 120) {
    throw invalidRequest('First and last name are required (120 characters maximum)');
  }

  const phone = typeof payload.phone === 'string' ? payload.phone.trim() : '';
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (phone.length > 80 || (phone && (!/^[+()\d.\-\s]+$/.test(phone) || phone.replace(/\D/g, '').length < 7 ||
      phone.replace(/\D/g, '').length > 20))) {
    throw invalidRequest('Enter a valid phone number');
  }
  if (email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw invalidRequest('Enter a valid email address');
  }
  if (!phone && !email) throw invalidRequest('Enter a phone number or email address');
  if (!['phone', 'whatsapp', 'email'].includes(payload.contactPreference)) {
    throw invalidRequest('Choose how the church may contact you');
  }
  if (payload.contactPreference === 'email' && !email) {
    throw invalidRequest('Enter an email address for email follow-up');
  }
  if (payload.contactPreference !== 'email' && !phone) {
    throw invalidRequest('Enter a phone number for phone or WhatsApp follow-up');
  }
  if (payload.consentToContact !== true) {
    throw invalidRequest('Consent is required before the church can follow up');
  }

  return {
    submissionId: payload.submissionId,
    firstName: payload.firstName.trim(),
    lastName: payload.lastName.trim(),
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
    contactPreference: payload.contactPreference,
  };
}

exports.handler = async (event) => {
  try {
    await connectDB();
    const params = event.queryStringParameters || {};
    const branchId = params.branchId;
    if (typeof branchId !== 'string' || !/^[a-f\d]{24}$/i.test(branchId)) {
      return response(400, { error: 'A valid branch is required' });
    }

    const branch = await Branch.findOne({ _id: branchId, status: 'active' })
      .select('name church')
      .lean();
    if (!branch) return response(404, { error: 'This branch is not available for visitor registration' });

    if (event.httpMethod === 'GET') {
      const church = await Church.findById(branch.church).select('name').lean();
      return response(200, {
        branch: { id: String(branch._id), name: branch.name },
        church: { name: church?.name || '' },
      });
    }

    if (event.httpMethod !== 'POST') return response(405, { error: 'Method not allowed' });
    if (typeof event.body === 'string' && event.body.length > 8192) {
      return response(413, { error: 'Registration form is too large' });
    }
    const payload = validatePayload(JSON.parse(event.body || '{}'));
    await enforceRateLimit(event);

    const existing = await VisitorRegistration.findOne({ submissionId: payload.submissionId });
    if (existing) {
      return response(200, { status: existing.status, message: 'Your registration has already been received.' });
    }

    try {
      const registration = await VisitorRegistration.create({
        ...payload,
        church: branch.church,
        branch: branch._id,
        contactConsentAt: new Date(),
      });
      return response(201, {
        status: registration.status,
        message: 'Thank you. Your details have been sent to the church for review.',
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      const registration = await VisitorRegistration.findOne({ submissionId: payload.submissionId });
      if (!registration) throw error;
      return response(200, { status: registration.status, message: 'Your registration has already been received.' });
    }
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('visitor-intake error:', err);
    return response(err.statusCode || 500, {
      error: err.statusCode ? err.message : 'Something went wrong. Please try again.',
    });
  }
};
