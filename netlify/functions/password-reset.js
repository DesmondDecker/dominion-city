const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { classify } = require('./lib/errors');
const { connectDB } = require('./lib/db');
const User = require('./models/User');
const LoginAttempt = require('./models/LoginAttempt');

const reply = (statusCode, body) => ({ statusCode, body: JSON.stringify(body) });

// Public: a single-use, one-hour code issued by an admin.
exports.handler = async (event) => {
  try {
    if (event.httpMethod !== 'POST') return reply(405, { error: 'Method not allowed' });
    await connectDB();
    const { email, code, password } = JSON.parse(event.body || '{}');
    if (![email, code, password].every((v) => typeof v === 'string' && v) || password.length < 8 || Buffer.byteLength(password) > 72) {
      return reply(400, { error: 'Enter your email, the code and a new password of 8 to 72 characters' });
    }
    const user = await User.findOneAndUpdate(
      { email: { $in: [email.trim(), email.trim().toLowerCase()] }, active: { $ne: false },
        resetCodeHash: crypto.createHash('sha256').update(code.trim().toLowerCase()).digest('hex'), resetExpiresAt: { $gt: new Date() } },
      { $set: { passwordHash: await bcrypt.hash(password, 10) }, $unset: { resetCodeHash: 1, resetExpiresAt: 1 }, $inc: { tokenVersion: 1 } }
    );
    if (!user) return reply(400, { error: 'That code is wrong or has expired. Ask your admin for a new one.' });
    await LoginAttempt.deleteMany({ email: { $in: [user.email, email.trim()] } });
    return reply(200, { success: true });
  } catch (err) {
    await classify(err);
    if (!err.statusCode) console.error('password-reset error:', err.name);
    return reply(err.statusCode || 500, { error: 'Could not reset the password' });
  }
};
