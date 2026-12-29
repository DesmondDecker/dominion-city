const mongoose = require('mongoose');
const { connectDB } = require('../lib/db');
const Church = require('../models/Church');
const Branch = require('../models/Branch');
const StaffInvite = require('../models/StaffInvite');
const { makeToken, makeEvent } = require('./helpers');
const { handler } = require('../staff-invites');
const { handler: acceptHandler } = require('../accept-invite');

describe('manual invite codes', () => {
  let church;
  let branch;
  let adminToken;

  beforeAll(async () => {
    await connectDB();
    church = await Church.create({ name: `Invite Test Church ${Date.now()}` });
    branch = await Branch.create({ church: church._id, name: 'Invite Branch', type: 'branch' });
    adminToken = makeToken({ userId: new mongoose.Types.ObjectId(), role: 'national_admin' });
  });

  afterAll(async () => {
    await mongoose.connection.close();
  });

  test('creates an 8-character manual code and accepts it once', async () => {
    const email = `manual-${Date.now()}@example.org`;
    const createResponse = await handler(makeEvent({
      method: 'POST',
      token: adminToken,
      body: {
        church: String(church._id),
        name: 'Manual Invite',
        email,
        role: 'campus_staff',
        branches: [String(branch._id)],
      },
    }));
    expect(createResponse.statusCode).toBe(201);

    const created = JSON.parse(createResponse.body);
    expect(created.delivery).toBe('manual');
    expect(created.code).toMatch(/^[A-Z2-9]{8}$/);
    expect(created.invite.code).toBe(created.code);

    const lookup = await acceptHandler(makeEvent({
      method: 'GET',
      query: { code: created.code },
    }));
    expect(lookup.statusCode).toBe(200);

    const accept = await acceptHandler(makeEvent({
      method: 'POST',
      body: { code: created.code, password: 'valid-password-123' },
    }));
    expect(accept.statusCode).toBe(201);
    expect(await StaffInvite.countDocuments({ code: created.code, acceptedAt: { $exists: true } })).toBe(1);

    const retry = await acceptHandler(makeEvent({
      method: 'POST',
      body: { code: created.code, password: 'valid-password-123' },
    }));
    expect(retry.statusCode).toBe(410);
  });

  test('rejects an unknown manual code', async () => {
    const response = await acceptHandler(makeEvent({
      method: 'GET',
      query: { code: 'NOTFOUND' },
    }));
    expect(response.statusCode).toBe(404);
  });
});
