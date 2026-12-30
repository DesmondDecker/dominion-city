const mongoose = require('mongoose');
const { connectDB } = require('../lib/db');
const Church = require('../models/Church');
const Branch = require('../models/Branch');
const Member = require('../models/Member');
const AttendanceRegister = require('../models/AttendanceRegister');
const CallCenterTask = require('../models/CallCenterTask');
const { makeToken, makeEvent } = require('./helpers');
const { handler } = require('../attendance-registers');

describe('attendance-registers.js', () => {
  let branch;
  let member;
  let token;
  let userId;

  beforeAll(async () => {
    await connectDB();
    const church = await Church.create({ name: 'Attendance Test Church' });
    branch = await Branch.create({ church: church._id, name: 'Attendance Branch', type: 'branch' });
    member = await Member.create({
      branch: branch._id,
      firstName: 'Test',
      lastName: 'Member',
      status: 'member',
    });
    userId = new mongoose.Types.ObjectId();
    token = makeToken({
      userId,
      role: 'branch_admin',
      branches: [branch._id],
    });
  });

  afterEach(async () => {
    await AttendanceRegister.deleteMany({});
    await CallCenterTask.deleteMany({});
  });

  afterAll(async () => {
    await mongoose.connection.close();
  });

  function attendanceRequest(status = 'draft') {
    return makeEvent({
      method: 'PUT',
      token,
      body: {
        branch: String(branch._id),
        serviceName: 'Sunday Service',
        serviceDate: '2026-11-29',
        serviceTime: '09:00',
        status,
        attendance: [{ member: String(member._id), status: status === 'finalized' ? 'absent' : 'unmarked' }],
      },
    });
  }

  test('saves a draft without treating unchecked members as absent', async () => {
    const response = await handler(attendanceRequest());
    const register = JSON.parse(response.body);

    expect(response.statusCode).toBe(200);
    expect(register.status).toBe('draft');
    expect(register.attendance[0].status).toBe('unmarked');
    expect(register.auditTrail.some((entry) => entry.action === 'attendance_changed')).toBe(false);
  });

  test('creates an empty draft service before any attendance is marked', async () => {
    const request = attendanceRequest();
    request.body = JSON.stringify({
      branch: String(branch._id),
      serviceName: 'Youth Conference',
      serviceDate: '2026-11-29',
      serviceTime: '15:00',
      status: 'draft',
      attendance: [],
    });

    const response = await handler(request);
    const register = JSON.parse(response.body);

    expect(response.statusCode).toBe(200);
    expect(register.serviceName).toBe('Youth Conference');
    expect(register.status).toBe('draft');
    expect(register.attendance).toHaveLength(0);
  });

  test('lists only the selected branch’s registers for one date', async () => {
    await handler(attendanceRequest());
    const response = await handler(makeEvent({
      method: 'GET',
      token,
      query: {
        list: 'day',
        branchId: String(branch._id),
        serviceDate: '2026-11-29',
      },
    }));

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toHaveLength(1);
    expect(JSON.parse(response.body)[0].serviceName).toBe('Sunday Service');
  });

  test('restricts daily register listing to authorized branches', async () => {
    const unauthorizedToken = makeToken({
      userId: new mongoose.Types.ObjectId(),
      role: 'branch_admin',
      branches: [new mongoose.Types.ObjectId()],
    });
    const response = await handler(makeEvent({
      method: 'GET',
      token: unauthorizedToken,
      query: {
        list: 'day',
        branchId: String(branch._id),
        serviceDate: '2026-11-29',
      },
    }));

    expect(response.statusCode).toBe(403);
  });

  test('finalizes the register and records the change in its audit trail', async () => {
    await handler(attendanceRequest());
    const response = await handler(attendanceRequest('finalized'));
    const register = JSON.parse(response.body);

    expect(register.status).toBe('finalized');
    expect(register.attendance[0].status).toBe('absent');
    expect(register.finalizedAt).toBeTruthy();
    expect(register.auditTrail.map((entry) => entry.action)).toEqual(
      expect.arrayContaining(['attendance_changed', 'register_finalized'])
    );
    const task = await CallCenterTask.findOne({ sourceKey: `member:${member._id}` }).lean();
    expect(task).toMatchObject({
      sourceType: 'member',
      sourceId: String(member._id),
      branch: branch._id,
      status: 'open',
      reason: 'Missed service: Sunday Service (2026-11-29)',
      createdBy: userId,
    });
  });

  test('repeated finalized saves do not create duplicate missed-service tasks', async () => {
    await handler(attendanceRequest('finalized'));
    await handler(attendanceRequest('finalized'));

    expect(await CallCenterTask.countDocuments({ sourceKey: `member:${member._id}` })).toBe(1);
  });

  test('rejects access to a branch outside the user scope', async () => {
    const unauthorizedToken = makeToken({
      userId: new mongoose.Types.ObjectId(),
      role: 'branch_admin',
      branches: [new mongoose.Types.ObjectId()],
    });
    const response = await handler(makeEvent({
      method: 'PUT',
      token: unauthorizedToken,
      body: {
        branch: String(branch._id),
        serviceName: 'Sunday Service',
        serviceDate: '2026-11-29',
        serviceTime: '09:00',
        status: 'draft',
        attendance: [{ member: String(member._id), status: 'present' }],
      },
    }));

    expect(response.statusCode).toBe(403);
  });

  test('rejects members from another branch', async () => {
    const otherChurch = await Church.create({ name: 'Other Attendance Church' });
    const otherBranch = await Branch.create({ church: otherChurch._id, name: 'Other Branch', type: 'branch' });
    const otherMember = await Member.create({
      branch: otherBranch._id,
      firstName: 'Other',
      lastName: 'Member',
      status: 'member',
    });
    const event = attendanceRequest();
    event.body = JSON.stringify({
      branch: String(branch._id),
      serviceName: 'Sunday Service',
      serviceDate: '2026-11-29',
      serviceTime: '09:00',
      status: 'draft',
      attendance: [{ member: String(otherMember._id), status: 'present' }],
    });

    const response = await handler(event);
    expect(response.statusCode).toBe(400);
  });
});
