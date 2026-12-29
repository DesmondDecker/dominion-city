const mongoose = require('mongoose');
const { connectDB } = require('../lib/db');
const { getChurchId } = require('../lib/church');
const Branch = require('../models/Branch');
const Church = require('../models/Church');
const Department = require('../models/Department');
const { makeToken, makeEvent } = require('./helpers');
const { handler } = require('../departments');

describe('departments.js creation validation', () => {
  let churchId;
  let branch;
  let adminToken;

  beforeAll(async () => {
    await connectDB();
    churchId = await getChurchId();
    branch = await Branch.create({
      church: churchId,
      name: `Department test branch ${Date.now()}`,
      type: 'branch',
    });
    adminToken = makeToken({ userId: new mongoose.Types.ObjectId(), role: 'national_admin' });
  });

  afterAll(async () => {
    await mongoose.connection.close();
  });

  test('uses the server church and accepts a valid branch department', async () => {
    const otherChurch = await Church.create({ name: `Other church ${Date.now()}` });
    const response = await handler(makeEvent({
      method: 'POST',
      token: adminToken,
      body: {
        church: String(otherChurch._id),
        name: `Department ${Date.now()}`,
        scope: 'branch',
        branch: String(branch._id),
      },
    }));

    expect(response.statusCode).toBe(201);
    const department = JSON.parse(response.body);
    expect(String(department.church)).toBe(String(churchId));
    expect(String(department.branch)).toBe(String(branch._id));
  });

  test('rejects a branch outside the current church', async () => {
    const otherChurch = await Church.create({ name: `Another church ${Date.now()}` });
    const otherBranch = await Branch.create({
      church: otherChurch._id,
      name: 'Foreign branch',
      type: 'branch',
    });
    const response = await handler(makeEvent({
      method: 'POST',
      token: adminToken,
      body: { name: 'Cross-church department', scope: 'branch', branch: String(otherBranch._id) },
    }));

    expect(response.statusCode).toBe(400);
    expect(await Department.countDocuments({ name: 'Cross-church department' })).toBe(0);
  });

  test('non-admin users cannot patch or delete departments', async () => {
    const department = await Department.create({
      church: churchId,
      name: `Protected department ${Date.now()}`,
      scope: 'branch',
      branch: branch._id,
    });
    const volunteerToken = makeToken({
      userId: new mongoose.Types.ObjectId(),
      role: 'checkin_volunteer',
      branches: [branch._id],
    });
    const patch = await handler(makeEvent({
      method: 'PATCH',
      token: volunteerToken,
      query: { id: String(department._id) },
      body: { name: 'Hijacked name' },
    }));
    const remove = await handler(makeEvent({
      method: 'DELETE',
      token: volunteerToken,
      query: { id: String(department._id) },
    }));

    expect(patch.statusCode).toBe(403);
    expect(remove.statusCode).toBe(403);
    expect((await Department.findById(department._id)).name).not.toBe('Hijacked name');
  });

  test('department heads cannot mutate departments outside their assignment', async () => {
    const assignedDepartment = await Department.create({
      church: churchId,
      name: `Assigned department ${Date.now()}`,
      scope: 'branch',
      branch: branch._id,
    });
    const otherDepartment = await Department.create({
      church: churchId,
      name: `Other department ${Date.now()}`,
      scope: 'branch',
      branch: branch._id,
    });
    const departmentHeadToken = makeToken({
      userId: new mongoose.Types.ObjectId(),
      role: 'department_head',
      branches: [branch._id],
      departments: [assignedDepartment._id],
    });
    const response = await handler(makeEvent({
      method: 'PATCH',
      token: departmentHeadToken,
      query: { id: String(otherDepartment._id) },
      body: { name: 'Not allowed' },
    }));

    expect(response.statusCode).toBe(403);
  });
});
