const { classify } = require('./lib/errors');
const { connectDB } = require('./lib/db');
const { requireAuth } = require('./lib/auth');
const Event = require('./models/Event');
const EventRSVP = require('./models/EventRSVP');

async function assertEventAccess(authUser, eventId) {
  const found = await Event.findById(eventId);
  const mine = (authUser.branches || []).map(String);
  const visible = found && (authUser.role === 'national_admin' || !found.branches?.length ||
    found.branches.some((b) => mine.includes(String(b))));
  if (!visible) {
    const err = new Error('Event not found');
    err.statusCode = 404;
    throw err;
  }
}

exports.handler = async (event) => {
  try {
    await connectDB();
    const authUser = await requireAuth(event, 'event-rsvps');
    const params = event.queryStringParameters || {};

    if (event.httpMethod === 'GET' && params.eventId) {
      await assertEventAccess(authUser, params.eventId);
      const rsvps = await EventRSVP.find({ event: params.eventId, status: 'going' }).sort({ createdAt: -1 });
      return { statusCode: 200, body: JSON.stringify(rsvps) };
    }

    if (event.httpMethod === 'POST') {
      const payload = JSON.parse(event.body || '{}');
      if (!payload.event) {
        return { statusCode: 400, body: JSON.stringify({ error: 'event is required' }) };
      }
      const found = await Event.findById(payload.event);
      if (!found) return { statusCode: 404, body: JSON.stringify({ error: 'Event not found' }) };

      // Upsert: re-RSVPing (or cancelling) updates the existing record
      // rather than creating duplicates.
      await assertEventAccess(authUser, payload.event);
      const filter = payload.member
        ? { event: payload.event, member: payload.member }
        : { event: payload.event, guestPhone: payload.guestPhone };

      const rsvp = await EventRSVP.findOneAndUpdate(
        filter,
        {
          event: payload.event,
          member: payload.member || null,
          guestName: payload.guestName,
          guestPhone: payload.guestPhone,
          status: payload.status || 'going',
        },
        { new: true, upsert: true }
      );
      return { statusCode: 201, body: JSON.stringify(rsvp) };
    }

    return { statusCode: 405, body: 'Method not allowed' };
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('event-rsvps error:', err);
    return {
      statusCode: err.statusCode || 500,
      body: JSON.stringify({ error: err.statusCode ? err.message : 'Something went wrong. Please try again.' }),
    };
  }
};
