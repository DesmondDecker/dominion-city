const { classify } = require('./lib/errors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { connectDB } = require('./lib/db');
const User = require('./models/User');
const Church = require('./models/Church');
const Branch = require('./models/Branch');
const Department = require('./models/Department');
const BootstrapLock = require('./models/BootstrapLock');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BOOTSTRAP_LOCK_ID = 'initial-admin';
const BOOTSTRAP_LOCK_MS = 5 * 60 * 1000;

const STANDARD_DEPARTMENTS = [
  { stableKey: 'choir', name: 'Choir', description: 'Music and worship ministration' },
  { stableKey: 'ushering', name: 'Ushering', description: 'Welcoming and seating' },
  { stableKey: 'media-technical', name: 'Media & Technical', description: 'Sound, projection, livestream' },
  { stableKey: 'protocol', name: 'Protocol', description: 'Guest and event coordination' },
  { stableKey: 'children-church', name: "Children's Church", description: 'Kids ministry' },
  { stableKey: 'evangelism-mobilisation', name: 'Evangelism & Mobilisation', description: 'Outreach and soul-winning', trackOutreachContacts: true },
  { stableKey: 'welfare', name: 'Welfare', description: 'Benevolence and member care' },
  { stableKey: 'prayer-band', name: 'Prayer Band', description: 'Intercession and prayer meetings' },
];

exports.handler = async (event) => {
  let lockOwner;
  try {
    await connectDB();

    if (event.httpMethod === 'GET') {
      // Used by the setup page to decide whether to show the bootstrap
      // form or redirect straight to login.
      const userCount = await User.countDocuments();
      return { statusCode: 200, body: JSON.stringify({ needsBootstrap: userCount === 0 }) };
    }

    if (event.httpMethod === 'POST') {
      // The critical guard: this endpoint permanently locks itself once
      // a single user exists, anywhere. No token, no special header can
      // reopen it — the only way this ever runs again is an empty
      // database, which shouldn't happen after go-live.
      const userCount = await User.countDocuments();
      if (userCount > 0) {
        return {
          statusCode: 403,
          body: JSON.stringify({ error: 'Setup has already been completed. Ask an existing admin to invite you instead.' }),
        };
      }

      const payload = JSON.parse(event.body || '{}');
      const name = typeof payload.name === 'string' ? payload.name.trim() : '';
      const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
      const password = typeof payload.password === 'string' ? payload.password : '';
      const churchName = typeof payload.churchName === 'string' ? payload.churchName.trim() : '';
      const branchName = typeof payload.branchName === 'string' ? payload.branchName.trim() : '';
      const branchAddress = typeof payload.branchAddress === 'string' ? payload.branchAddress.trim() : '';
      const country = typeof payload.country === 'string' ? payload.country.trim() : '';
      const region = typeof payload.region === 'string' ? payload.region.trim() : '';
      const timeZone = typeof payload.timeZone === 'string' ? payload.timeZone.trim() : 'Africa/Freetown';
      if (
        !name ||
        name.length > 120 ||
        !EMAIL_PATTERN.test(email) ||
        email.length > 254 ||
        password.length < 8 ||
        Buffer.byteLength(password, 'utf8') > 72 ||
        churchName.length < 2 ||
        churchName.length > 120 ||
        branchName.length < 2 ||
        branchName.length > 120 ||
        branchAddress.length > 240 ||
        country.length > 120 ||
        region.length > 120 ||
        timeZone.length > 120
      ) {
        return {
          statusCode: 400,
          body: JSON.stringify({ error: 'Enter church and branch names, valid contact details, and a password (8–72 UTF-8 bytes).' }),
        };
      }

      lockOwner = crypto.randomBytes(16).toString('hex');
      try {
        await BootstrapLock.deleteMany({
          _id: BOOTSTRAP_LOCK_ID,
          expiresAt: { $lte: new Date() },
        });
        await BootstrapLock.create({
          _id: BOOTSTRAP_LOCK_ID,
          owner: lockOwner,
          expiresAt: new Date(Date.now() + BOOTSTRAP_LOCK_MS),
        });
      } catch (lockError) {
        if (lockError.code === 11000) {
          return {
            statusCode: 409,
            body: JSON.stringify({ error: 'Another setup request is in progress. Refresh and try again shortly.' }),
          };
        }
        throw lockError;
      }

      if (await User.countDocuments() > 0) {
        await BootstrapLock.deleteOne({ _id: BOOTSTRAP_LOCK_ID, owner: lockOwner });
        lockOwner = null;
        return {
          statusCode: 403,
          body: JSON.stringify({ error: 'Setup has already been completed. Ask an existing admin to invite you instead.' }),
        };
      }

      const church = await Church.findOne();
      let identity;
      if (!church) {
        identity = await Church.create({
          name: churchName,
          country,
          region,
          address: branchAddress,
          defaultSettings: { atRiskWeeksThreshold: 4, timeZone, currency: 'SLL' },
        });
      } else if (churchName) {
        identity = await Church.findByIdAndUpdate(church._id, {
          $set: {
            name: churchName,
            country,
            region,
            address: branchAddress,
            'defaultSettings.timeZone': timeZone,
          },
        }, { new: true });
      }

      const branch = await Branch.create({
        church: identity._id,
        identityKey: 'primary',
        name: branchName,
        type: 'branch',
        address: branchAddress,
        status: 'active',
        timeZone,
        adminUsers: [],
        serviceTimes: ['Sunday 9:00 AM'],
      });
      await Church.findByIdAndUpdate(identity._id, { primaryBranch: branch._id });

      for (const department of STANDARD_DEPARTMENTS) {
        await Department.findOneAndUpdate(
          { church: identity._id, branch: branch._id, stableKey: department.stableKey },
          {
            $setOnInsert: {
              church: identity._id,
              branch: branch._id,
              scope: 'branch',
              stableKey: department.stableKey,
              name: department.name,
              description: department.description,
              trackOutreachContacts: !!department.trackOutreachContacts,
              joinPolicy: 'open',
            },
          },
          { upsert: true, new: true }
        );
      }

      const passwordHash = await bcrypt.hash(password, 10);
      const user = await User.create({
        name,
        email,
        passwordHash,
        role: 'national_admin',
        branches: [branch._id],
        departments: [],
        territories: [],
      });
      await Branch.findByIdAndUpdate(branch._id, { adminUsers: [user._id] });

      const token = jwt.sign(
        { userId: user._id, role: user.role, branches: [branch._id], departments: [], territories: [] },
        process.env.JWT_SECRET,
        { expiresIn: '30d' }
      );

      await BootstrapLock.deleteOne({ _id: BOOTSTRAP_LOCK_ID, owner: lockOwner });
      lockOwner = null;

      return {
        statusCode: 201,
        body: JSON.stringify({ token, user: { id: user._id, name: user.name, role: user.role } }),
      };
    }

    return { statusCode: 405, body: 'Method not allowed' };
  } catch (err) {
    if (lockOwner) {
      try {
        await BootstrapLock.deleteOne({ _id: BOOTSTRAP_LOCK_ID, owner: lockOwner });
      } catch (lockError) {
        console.error('bootstrap lock cleanup error:', lockError);
      }
    }
    await classify(err);
    if (!err.statusCode) console.error('bootstrap error:', err);
    return {
      statusCode: err.statusCode || 500,
      body: JSON.stringify({ error: err.statusCode ? err.message : 'Something went wrong. Please try again.' }),
    };
  }
};
