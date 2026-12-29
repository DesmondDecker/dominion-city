const mongoose = require('mongoose');
const { connectDB } = require('../lib/db');
const Church = require('../models/Church');
const Branch = require('../models/Branch');
const Member = require('../models/Member');
const { makeToken, makeEvent } = require('./helpers');
const { handler } = require('../members');

describe('members.js search', () => {
  let branch;
  let token;

  beforeAll(async () => {
    await connectDB();
    const church = await Church.create({ name: 'Member Search Test Church' });
    branch = await Branch.create({ church: church._id, name: 'Member Search Branch', type: 'branch' });
    token = makeToken({ userId: new mongoose.Types.ObjectId(), role: 'branch_admin', branches: [branch._id] });
    await Member.create([
      { branch: branch._id, firstName: 'Grace', lastName: 'Hopper', phone: '555-0001' },
      { branch: branch._id, firstName: 'Grace', lastName: 'Other', phone: '555-0002' },
      { branch: branch._id, firstName: 'Literal', lastName: 'Bracket [Name]', phone: '555-0003' },
    ]);
  });

  afterAll(async () => {
    await mongoose.connection.close();
  });

  async function search(q) {
    return handler(makeEvent({
      method: 'GET',
      token,
      query: { branchId: String(branch._id), q },
    }));
  }

  test('matches multi-word first and last names', async () => {
    const response = await search('Grace Hopper');
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).map((member) => member.lastName)).toEqual(['Hopper']);
  });

  test('treats regex metacharacters as literal search text', async () => {
    const response = await search('[');
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).map((member) => member.lastName)).toEqual(['Bracket [Name]']);
  });

  test('repeated creates with the same client operation id do not duplicate members', async () => {
    const operationId = `member-create-${Date.now()}`;
    const event = makeEvent({
      method: 'POST',
      token,
      body: {
        branch: String(branch._id),
        firstName: 'Idempotent',
        lastName: 'Member',
        clientOperationId: operationId,
      },
    });
    const first = await handler(event);
    const retry = await handler(event);

    expect(first.statusCode).toBe(201);
    expect(retry.statusCode).toBe(200);
    expect(await Member.countDocuments({ clientOperationId: operationId })).toBe(1);
  });
});
