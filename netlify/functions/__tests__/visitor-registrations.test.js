const mongoose = require('mongoose');
const { randomUUID } = require('crypto');
const { connectDB } = require('../lib/db');
const Church = require('../models/Church');
const Branch = require('../models/Branch');
const Member = require('../models/Member');
const VisitorRegistration = require('../models/VisitorRegistration');
const { makeToken, makeEvent } = require('./helpers');
const { handler: intakeHandler } = require('../visitor-intake');
const { handler: registrationsHandler } = require('../visitor-registrations');

describe('visitor registration workflow', () => {
  let branch;
  let otherBranch;
  let branchAdminToken;
  let nationalAdminToken;
  let volunteerToken;

  beforeAll(async () => {
    await connectDB();
    const church = await Church.create({ name: 'Visitor Registration Test Church' });
    branch = await Branch.create({
      church: church._id,
      name: 'Visitor Registration Branch',
      type: 'branch',
      status: 'active',
    });
    otherBranch = await Branch.create({
      church: church._id,
      name: 'Other Visitor Registration Branch',
      type: 'branch',
      status: 'active',
    });
    branchAdminToken = makeToken({
      userId: new mongoose.Types.ObjectId(),
      role: 'branch_admin',
      branches: [branch._id],
    });
    nationalAdminToken = makeToken({
      userId: new mongoose.Types.ObjectId(),
      role: 'national_admin',
    });
    volunteerToken = makeToken({
      userId: new mongoose.Types.ObjectId(),
      role: 'checkin_volunteer',
      branches: [branch._id],
    });
  });

  afterAll(async () => {
    await mongoose.connection.close();
  });

  function formPayload(overrides = {}) {
    return {
      submissionId: randomUUID(),
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '+232 76 123 456',
      email: 'ada@example.com',
      contactPreference: 'whatsapp',
      consentToContact: true,
      ...overrides,
    };
  }

  function publicEvent(method, body, branchId = branch._id, ip) {
    const event = makeEvent({
      method,
      query: { branchId: String(branchId) },
      body,
    });
    if (ip) event.headers['x-nf-client-connection-ip'] = ip;
    return event;
  }

  test('returns only public branch details for an active branch', async () => {
    const response = await intakeHandler(publicEvent('GET'));

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      branch: { id: String(branch._id), name: branch.name },
      church: { name: 'Visitor Registration Test Church' },
    });
  });

  test('requires explicit contact consent and stores no rejected submission', async () => {
    const payload = formPayload({ consentToContact: false });
    const response = await intakeHandler(publicEvent('POST', payload));

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error).toMatch(/Consent is required/);
    expect(await VisitorRegistration.countDocuments({ submissionId: payload.submissionId })).toBe(0);
  });

  test('accepts a submission as pending and safely deduplicates retries', async () => {
    const payload = formPayload();
    const first = await intakeHandler(publicEvent('POST', payload));
    const retry = await intakeHandler(publicEvent('POST', payload));

    expect(first.statusCode).toBe(201);
    expect(JSON.parse(first.body).status).toBe('pending');
    expect(retry.statusCode).toBe(200);
    expect(await VisitorRegistration.countDocuments({ submissionId: payload.submissionId })).toBe(1);
  });

  test('limits repeated public submissions from the same IP', async () => {
    const responses = [];
    for (let index = 0; index < 6; index++) {
      responses.push(await intakeHandler(publicEvent(
        'POST',
        formPayload(),
        branch._id,
        '203.0.113.250'
      )));
    }

    expect(responses.slice(0, 5).every((response) => response.statusCode === 201)).toBe(true);
    expect(responses[5].statusCode).toBe(429);
  });

  test('requires admin authentication and prevents cross-branch review', async () => {
    const unauthenticated = await registrationsHandler(makeEvent({ method: 'GET' }));
    const volunteer = await registrationsHandler(makeEvent({
      method: 'GET',
      token: volunteerToken,
    }));
    const crossBranch = await registrationsHandler(makeEvent({
      method: 'GET',
      token: branchAdminToken,
      query: { branchId: String(otherBranch._id) },
    }));

    expect(unauthenticated.statusCode).toBe(401);
    expect(volunteer.statusCode).toBe(403);
    expect(crossBranch.statusCode).toBe(403);
  });

  test('does not allow browser or intermediary caching of review data', async () => {
    const response = await registrationsHandler(makeEvent({
      method: 'GET',
      token: nationalAdminToken,
      query: { status: 'all' },
    }));

    expect(response.statusCode).toBe(200);
    expect(response.headers['Cache-Control']).toMatch(/private, no-store/);
  });

  test('approval creates one consent-linked visitor member and is retry-safe', async () => {
    const payload = formPayload({ firstName: 'Grace', lastName: 'Hopper' });
    await intakeHandler(publicEvent('POST', payload));
    const registration = await VisitorRegistration.findOne({ submissionId: payload.submissionId });
    const event = makeEvent({
      method: 'PATCH',
      token: branchAdminToken,
      query: { id: String(registration._id) },
      body: { action: 'approve' },
    });

    const first = await registrationsHandler(event);
    const retry = await registrationsHandler(event);
    const result = JSON.parse(first.body);
    const member = await Member.findOne({ clientOperationId: `visitor-registration-${registration._id}` });

    expect(first.statusCode).toBe(200);
    expect(retry.statusCode).toBe(200);
    expect(result.registration.status).toBe('approved');
    expect(member).toMatchObject({
      firstName: 'Grace',
      lastName: 'Hopper',
      status: 'visitor',
      visitorContactPreference: 'whatsapp',
      phone: '+232 76 123 456',
      email: 'ada@example.com',
    });
    expect(member.visitorContactConsentAt).toBeInstanceOf(Date);
    expect(await Member.countDocuments({ clientOperationId: `visitor-registration-${registration._id}` })).toBe(1);
  });

  test('declined registrations cannot create member records', async () => {
    const payload = formPayload({ firstName: 'Declined', lastName: 'Visitor' });
    await intakeHandler(publicEvent('POST', payload));
    const registration = await VisitorRegistration.findOne({ submissionId: payload.submissionId });
    const event = makeEvent({
      method: 'PATCH',
      token: nationalAdminToken,
      query: { id: String(registration._id) },
      body: { action: 'decline' },
    });

    const response = await registrationsHandler(event);
    const secondAction = await registrationsHandler({
      ...event,
      body: JSON.stringify({ action: 'approve' }),
    });

    expect(response.statusCode).toBe(200);
    expect(secondAction.statusCode).toBe(409);
    expect(await Member.countDocuments({ clientOperationId: `visitor-registration-${registration._id}` })).toBe(0);
  });
});
