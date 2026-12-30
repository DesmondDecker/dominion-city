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

  test('imports member details and skips existing email or phone matches', async () => {
    const response = await handler(makeEvent({
      method: 'POST',
      token,
      query: { import: 'true' },
      body: {
        branch: String(branch._id),
        rows: [
          {
            firstName: 'Ada',
            lastName: 'Lovelace',
            email: 'ada@example.com',
            phone: '555-0100',
            dateOfBirth: '1815-12-10',
            address: '12 Example Street',
            occupation: 'Mathematician',
            sourceLine: 2,
            clientOperationId: 'csv-import-ada-1',
          },
          {
            firstName: 'Duplicate',
            lastName: 'Email',
            email: 'ADA@example.com',
            sourceLine: 3,
            clientOperationId: 'csv-import-ada-2',
          },
          {
            firstName: 'Duplicate',
            lastName: 'Phone',
            phone: '555 0001',
            sourceLine: 4,
            clientOperationId: 'csv-import-ada-3',
          },
        ],
      },
    }));

    expect(response.statusCode).toBe(201);
    expect(JSON.parse(response.body)).toMatchObject({
      created: 1,
      skipped: [
        { row: 3, reason: expect.stringContaining('already exists') },
        { row: 4, reason: expect.stringContaining('already exists') },
      ],
    });
    const imported = await Member.findOne({ email: 'ada@example.com' }).lean();
    expect(imported).toMatchObject({
      firstName: 'Ada',
      lastName: 'Lovelace',
      address: '12 Example Street',
      occupation: 'Mathematician',
    });
    expect(imported.dateOfBirth.toISOString()).toBe('1815-12-10T00:00:00.000Z');
  });

  test('rejects invalid CSV import rows before inserting any members', async () => {
    const response = await handler(makeEvent({
      method: 'POST',
      token,
      query: { import: 'true' },
      body: {
        branch: String(branch._id),
        rows: [
          {
            firstName: 'Invalid',
            lastName: 'Date',
            dateOfBirth: '1815-02-31',
            sourceLine: 2,
            clientOperationId: 'csv-import-invalid-date',
          },
        ],
      },
    }));

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error).toMatch(/Row 2: dateOfBirth/);
    expect(await Member.countDocuments({ firstName: 'Invalid' })).toBe(0);
  });

  test('retries an import row with no contact details without duplicating it', async () => {
    const request = makeEvent({
      method: 'POST',
      token,
      query: { import: 'true' },
      body: {
        branch: String(branch._id),
        rows: [{
          firstName: 'Retry',
          lastName: 'Safe',
          status: 'member',
          sourceLine: 2,
          clientOperationId: 'csv-import-retry-safe',
        }],
      },
    });

    expect(JSON.parse((await handler(request)).body).created).toBe(1);
    const retry = JSON.parse((await handler(request)).body);
    expect(retry.created).toBe(0);
    expect(retry.skipped[0].reason).toMatch(/already processed/);
    expect(await Member.countDocuments({ clientOperationId: 'csv-import-retry-safe' })).toBe(1);
  });
});
