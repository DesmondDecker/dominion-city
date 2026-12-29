const mongoose = require('mongoose');
const { connectDB } = require('../lib/db');
const Church = require('../models/Church');
const Branch = require('../models/Branch');
const Department = require('../models/Department');
const Member = require('../models/Member');
const EvangelismContact = require('../models/EvangelismContact');
const CallCenterTask = require('../models/CallCenterTask');
const { makeToken, makeEvent } = require('./helpers');
const { handler } = require('../call-center');
const evangelismContactsHandler = require('../evangelism-contacts').handler;

describe('call-center.js', () => {
  let branch;
  let member;
  let contact;
  let department;
  let token;
  let userId;

  beforeAll(async () => {
    await connectDB();
    const church = await Church.create({ name: 'Call Centre Test Church' });
    branch = await Branch.create({ church: church._id, name: 'Test Branch', type: 'branch' });
    department = await Department.create({
      church: church._id,
      name: 'Evangelism',
      branch: branch._id,
      scope: 'branch',
      trackOutreachContacts: true,
    });
    userId = new mongoose.Types.ObjectId();
    member = await Member.create({
      branch: branch._id,
      firstName: 'Grace',
      lastName: 'Member',
      phone: '+23270000000',
      status: 'at-risk',
    });
    contact = await EvangelismContact.create({
      department: department._id,
      branch: branch._id,
      contactedBy: userId,
      contactedAt: new Date(),
      name: 'New Friend',
      phone: '+23271111111',
      outcome: 'interested',
      followUpNeeded: true,
      clientEventId: 'evangelism-event-test',
    });
    token = makeToken({ userId, role: 'branch_admin', branches: [branch._id] });
  });

  afterAll(async () => {
    await mongoose.connection.close();
  });

  test('GET returns eligible member and evangelism follow-ups for the branch', async () => {
    const response = await handler(makeEvent({
      method: 'GET',
      token,
      query: { branchId: String(branch._id) },
    }));
    const data = JSON.parse(response.body);
    expect(response.statusCode).toBe(200);
    expect(data.tasks.map((task) => task.sourceKey)).toEqual(expect.arrayContaining([
      `member:${member._id}`,
      'evangelism_contact:evangelism-event-test',
    ]));
    expect(data.totals).toMatchObject({ open: 2, members: 1, evangelism: 1 });
  });

  test('GET also flags members past the branch attendance threshold', async () => {
    const absentMember = await Member.create({
      branch: branch._id,
      firstName: 'Absent',
      lastName: 'Member',
      status: 'member',
      lastAttendedAt: new Date(Date.now() - 6 * 7 * 24 * 60 * 60 * 1000),
    });
    const response = await handler(makeEvent({
      method: 'GET',
      token,
      query: { branchId: String(branch._id) },
    }));
    const data = JSON.parse(response.body);
    const absentTask = data.tasks.find((task) => task.sourceId === String(absentMember._id));

    expect(absentTask).toMatchObject({
      sourceType: 'member',
      reason: 'Pastoral check-in',
      status: 'open',
    });
  });

  test('call outcomes are saved and the event id makes retries idempotent', async () => {
    const callEvent = makeEvent({
      method: 'POST',
      token,
      body: {
        sourceType: 'member',
        sourceId: String(member._id),
        call: {
          clientEventId: 'call-event-idempotent',
          outcome: 'follow_up',
          notes: 'Asked for a call next week.',
          nextFollowUpAt: '2026-12-07',
        },
      },
    });

    const first = await handler(callEvent);
    const retry = await handler(callEvent);
    const saved = await CallCenterTask.findOne({ sourceKey: `member:${member._id}` });
    expect(first.statusCode).toBe(201);
    expect(retry.statusCode).toBe(200);
    expect(saved.interactions).toHaveLength(1);
    expect(saved.status).toBe('open');
    expect(saved.interactions[0].calledBy.toString()).toBe(String(userId));
  });

  test('call again outcome requires a next follow-up date', async () => {
    const response = await handler(makeEvent({
      method: 'POST',
      token,
      body: {
        sourceType: 'member',
        sourceId: String(member._id),
        call: {
          clientEventId: 'call-event-missing-next-date',
          outcome: 'follow_up',
          notes: 'Try again.',
        },
      },
    }));

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error).toMatch(/date is required/);
  });

  test('resolved outcome completes the follow-up', async () => {
    const response = await handler(makeEvent({
      method: 'POST',
      token,
      body: {
        sourceType: 'evangelism_contact',
        sourceId: contact.clientEventId,
        call: { clientEventId: 'call-event-resolved', outcome: 'resolved' },
      },
    }));
    expect(response.statusCode).toBe(201);
    expect(JSON.parse(response.body).status).toBe('completed');
  });

  test('a member or visitor can be manually scheduled with a reason and due date', async () => {
    const response = await handler(makeEvent({
      method: 'POST',
      token,
      body: {
        action: 'schedule',
        sourceType: 'member',
        sourceId: String(member._id),
        reason: 'Welcome call',
        dueAt: '2026-12-10',
      },
    }));
    const task = await CallCenterTask.findOne({ sourceKey: `member:${member._id}` });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      sourceType: 'member',
      reason: 'Welcome call',
      status: 'open',
    });
    expect(new Date(task.dueAt).toISOString().slice(0, 10)).toBe('2026-12-10');
  });

  test('manual scheduling validates the reason and enforces branch access', async () => {
    const invalid = await handler(makeEvent({
      method: 'POST',
      token,
      body: {
        action: 'schedule',
        sourceType: 'member',
        sourceId: String(member._id),
        reason: ' ',
      },
    }));
    const otherMember = await Member.create({
      branch: new mongoose.Types.ObjectId(),
      firstName: 'Out of scope',
      lastName: 'Visitor',
      status: 'visitor',
    });
    const denied = await handler(makeEvent({
      method: 'POST',
      token,
      body: {
        action: 'schedule',
        sourceType: 'member',
        sourceId: String(otherMember._id),
        reason: 'Welcome call',
      },
    }));

    expect(invalid.statusCode).toBe(400);
    expect(denied.statusCode).toBe(403);
  });

  test('a completed follow-up can be reopened and the status change is audited', async () => {
    const response = await handler(makeEvent({
      method: 'PATCH',
      token,
      query: { sourceKey: `evangelism_contact:${contact.clientEventId}` },
      body: { status: 'open', dueAt: '2026-12-10' },
    }));
    const saved = await CallCenterTask.findOne({ sourceKey: `evangelism_contact:${contact.clientEventId}` });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).status).toBe('open');
    expect(saved.statusHistory.map((change) => change.reason)).toEqual(['call_resolved', 'reopened']);
  });

  test('branch-scoped staff cannot access another branch or its members', async () => {
    const otherBranch = await Branch.create({
      church: branch.church,
      name: 'Other Branch',
      type: 'branch',
    });
    const otherMember = await Member.create({
      branch: otherBranch._id,
      firstName: 'Private',
      lastName: 'Member',
      status: 'visitor',
    });
    const deniedGet = await handler(makeEvent({
      method: 'GET',
      token,
      query: { branchId: String(otherBranch._id) },
    }));
    const deniedPost = await handler(makeEvent({
      method: 'POST',
      token,
      body: {
        sourceType: 'member',
        sourceId: String(otherMember._id),
        call: { clientEventId: 'unauthorized-call', outcome: 'reached' },
      },
    }));

    expect(deniedGet.statusCode).toBe(403);
    expect(deniedPost.statusCode).toBe(403);
  });

  test('national evangelism records assigned to other branches stay outside the caller scope', async () => {
    const otherBranch = await Branch.create({
      church: branch.church,
      name: 'Private Outreach Branch',
      type: 'branch',
    });
    const nationalDepartment = await Department.create({
      church: branch.church,
      name: 'National Evangelism',
      scope: 'national',
      trackOutreachContacts: true,
    });
    const privateContact = await EvangelismContact.create({
      department: nationalDepartment._id,
      branch: otherBranch._id,
      contactedBy: userId,
      contactedAt: new Date(),
      name: 'Private Outreach Contact',
      followUpNeeded: true,
      clientEventId: 'private-national-outreach',
    });

    const response = await handler(makeEvent({ method: 'GET', token }));
    const data = JSON.parse(response.body);
    const deniedCall = await handler(makeEvent({
      method: 'POST',
      token,
      body: {
        sourceType: 'evangelism_contact',
        sourceId: privateContact.clientEventId,
        call: { clientEventId: 'private-contact-call', outcome: 'reached' },
      },
    }));

    expect(data.tasks.some((task) => task.sourceId === privateContact.clientEventId)).toBe(false);
    expect(deniedCall.statusCode).toBe(403);
  });

  test('outreach contacts created from the call center keep their selected branch', async () => {
    const response = await evangelismContactsHandler(makeEvent({
      method: 'POST',
      token,
      body: {
        department: String(department._id),
        branch: String(branch._id),
        clientEventId: 'call-center-outreach-branch',
        contactedAt: new Date().toISOString(),
        name: 'Outreach Follow-up',
        phone: '+23272222222',
        outcome: 'interested',
        followUpNeeded: true,
        followUpDate: '2026-12-08',
      },
    }));
    const data = JSON.parse(response.body);
    expect(response.statusCode).toBe(201);
    expect(String(data.branch)).toBe(String(branch._id));
    expect(data.followUpNeeded).toBe(true);
  });

  test('invalid call outcomes are rejected', async () => {
    const response = await handler(makeEvent({
      method: 'POST',
      token,
      body: {
        sourceType: 'member',
        sourceId: String(member._id),
        call: { clientEventId: 'bad-outcome', outcome: 'send-message' },
      },
    }));
    expect(response.statusCode).toBe(400);
  });
});
