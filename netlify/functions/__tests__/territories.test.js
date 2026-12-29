const mongoose = require('mongoose');
const { connectDB } = require('../lib/db');
const Territory = require('../models/Territory');
const Church = require('../models/Church');
const { makeToken, makeEvent } = require('./helpers');
const { handler } = require('../territories');

describe('territories.js hierarchy and access', () => {
  let adminToken;
  let continent;

  beforeAll(async () => {
    await connectDB();
    adminToken = makeToken({ userId: new mongoose.Types.ObjectId(), role: 'national_admin' });
    const response = await handler(makeEvent({
      method: 'POST',
      token: adminToken,
      body: { name: `Territory test ${Date.now()}`, type: 'continent' },
    }));
    expect(response.statusCode).toBe(201);
    continent = JSON.parse(response.body);
  });

  afterAll(async () => {
    await mongoose.connection.close();
  });

  test('allows compatible hierarchy and rejects incompatible parent types', async () => {
    const countryResponse = await handler(makeEvent({
      method: 'POST',
      token: adminToken,
      body: { name: `Country ${Date.now()}`, type: 'country', parentTerritory: continent._id },
    }));
    expect(countryResponse.statusCode).toBe(201);

    const invalidResponse = await handler(makeEvent({
      method: 'POST',
      token: adminToken,
      body: { name: 'Invalid region parent', type: 'region', parentTerritory: continent._id },
    }));
    expect(invalidResponse.statusCode).toBe(400);
  });

  test('rejects a parent territory from another church', async () => {
    const otherChurch = await Church.create({ name: `Other church ${Date.now()}` });
    const otherParent = await Territory.create({
      church: otherChurch._id,
      name: 'Other continent',
      type: 'continent',
    });
    const response = await handler(makeEvent({
      method: 'POST',
      token: adminToken,
      body: { name: 'Cross-church country', type: 'country', parentTerritory: otherParent._id },
    }));
    expect(response.statusCode).toBe(400);
  });

  test('scopes direct territory reads to the user', async () => {
    const scopedToken = makeToken({
      userId: new mongoose.Types.ObjectId(),
      role: 'territory_admin',
      territories: [new mongoose.Types.ObjectId()],
    });
    const response = await handler(makeEvent({
      token: scopedToken,
      query: { id: String(continent._id) },
    }));
    expect(response.statusCode).toBe(403);
  });
});
