const mongoose = require('mongoose');
const { connectDB } = require('../lib/db');
const Event = require('../models/Event');
const StaffInvite = require('../models/StaffInvite');
const { makeToken, makeEvent } = require('./helpers');

const id = () => new mongoose.Types.ObjectId();
const branch = id();
const token = makeToken({ userId: id(), role: 'branch_admin', branches: [branch] });
const call = (name, opts) => require(`../${name}`).handler(makeEvent({ token, ...opts }));

beforeAll(connectDB);
afterAll(() => mongoose.connection.close());

test('login and invite acceptance reject query-operator objects', async () => {
  expect((await call('auth-login', { method: 'POST', body: { email: { $ne: null }, password: 'x' } })).statusCode).toBe(400);
  expect((await call('accept-invite', { method: 'POST', body: { token: { $ne: null }, password: 'password123' } })).statusCode).toBe(400);
});

test('a branch admin cannot read a national admin invite code', async () => {
  await StaffInvite.create({ church: id(), name: 'N', email: 'n@x.org', role: 'national_admin', branches: [branch], code: 'SECRET22', invitedBy: id(), expiresAt: new Date(Date.now() + 1e6) });
  expect((await call('staff-invites', { method: 'GET' })).body).not.toContain('SECRET22');
});

test('a branch user cannot delete a national event', async () => {
  const national = await Event.create({ church: id(), title: 'All', startsAt: new Date(), branches: [] });
  const res = await call('events', { method: 'DELETE', query: { id: String(national._id) } });
  expect(res.statusCode).toBe(403);
});

test('bad input is a 400, so the offline queue does not retry it forever', async () => {
  expect((await call('members', { method: 'GET', query: { id: 'nope' } })).statusCode).toBe(400);
});

test('health check answers, and server errors raise one alert without details', async () => {
  expect((await require('../health').handler(makeEvent({}))).statusCode).toBe(200);
  const sent = [];
  const realFetch = global.fetch;
  process.env.ALERT_WEBHOOK_URL = 'https://example.invalid/hook';
  global.fetch = async (_url, options) => sent.push(options.body);
  const { classify } = require('../lib/errors');
  await classify(new Error('member phone 076000'));
  await classify(new Error('again'));
  global.fetch = realFetch;
  delete process.env.ALERT_WEBHOOK_URL;
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toContain('076000');
});

test('the developer page is hidden from admins not on the developer list', async () => {
  delete process.env.DEVELOPER_EMAILS;
  expect((await call('developer', { method: 'GET' })).statusCode).toBe(404);
});

test('deactivation and role limits apply to tokens already issued', async () => {
  const User = require('../models/User');
  const user = await User.create({ name: 'V', email: 'v@x.org', passwordHash: 'x', role: 'checkin_volunteer', branches: [branch] });
  const stale = makeToken({ userId: user._id, role: 'national_admin', branches: [branch] });
  const run = () => require('../members').handler(makeEvent({ method: 'DELETE', token: stale, query: { id: String(id()) } }));
  expect((await run()).statusCode).toBe(403);
  await User.updateOne({ _id: user._id }, { active: false });
  expect((await run()).statusCode).toBe(401);
});

test('an admin reset code changes the password once', async () => {
  const User = require('../models/User');
  const boss = await User.create({ name: 'B', email: 'boss@x.org', passwordHash: 'x', role: 'national_admin' });
  const staff = await User.create({ name: 'S', email: 's@x.org', passwordHash: 'x', role: 'campus_staff', branches: [branch] });
  const issued = await require('../staff-accounts').handler(makeEvent({ method: 'PATCH', token: makeToken({ userId: boss._id, role: 'national_admin' }), body: { userId: staff._id, action: 'reset-code' } }));
  const body = { email: 's@x.org', code: JSON.parse(issued.body).code, password: 'new-password-1' };
  const reset = () => require('../password-reset').handler(makeEvent({ method: 'POST', body }));
  expect((await reset()).statusCode).toBe(200);
  expect((await reset()).statusCode).toBe(400);
});
