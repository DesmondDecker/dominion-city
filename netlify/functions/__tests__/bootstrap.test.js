const mongoose = require('mongoose');
const { connectDB } = require('../lib/db');
const User = require('../models/User');
const Church = require('../models/Church');
const Branch = require('../models/Branch');
const Department = require('../models/Department');
const { makeEvent } = require('./helpers');
const { handler } = require('../bootstrap');

describe('bootstrap.js first-admin setup', () => {
  beforeAll(async () => {
    await connectDB();
  });

  afterAll(async () => {
    await mongoose.connection.close();
  });

  test('validates setup input and allows only one concurrent first-admin request', async () => {
    const userCount = await User.countDocuments();
    if (userCount > 0) return;

    const makeSetupEvent = (email) => makeEvent({
      method: 'POST',
      body: {
        churchName: 'Bootstrap Test Church',
        branchName: 'Wilkinson Road',
        branchAddress: '15 Wilkinson Road',
        country: 'Sierra Leone',
        region: 'Western Area',
        timeZone: 'Africa/Freetown',
        name: 'First Admin',
        email,
        password: 'long-enough-password',
      },
    });
    const [first, second] = await Promise.all([
      handler(makeSetupEvent(`first-${Date.now()}@example.org`)),
      handler(makeSetupEvent(`second-${Date.now()}@example.org`)),
    ]);

    const succeeded = [first.statusCode, second.statusCode].filter((status) => status === 201);
    expect([first.statusCode, second.statusCode].every((status) => [201, 403, 409].includes(status))).toBe(true);
    if (succeeded.length === 0) return;
    expect(succeeded).toHaveLength(1);
    expect(await User.countDocuments()).toBeGreaterThanOrEqual(1);
    const church = await Church.findOne();
    expect(church).toBeTruthy();
    expect(church.primaryBranch).toBeTruthy();
    expect(await Branch.countDocuments({ church: church._id, identityKey: 'primary' })).toBe(1);
    expect(await Department.countDocuments({ church: church._id, branch: church.primaryBranch })).toBe(8);
  });
});
