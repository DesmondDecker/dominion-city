const mongoose = require('mongoose');

const VisitorRegistrationRateLimitSchema = new mongoose.Schema({
  windowKey: { type: String, required: true, unique: true },
  count: { type: Number, required: true, default: 0 },
  expiresAt: { type: Date, required: true },
});

VisitorRegistrationRateLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports =
  mongoose.models.VisitorRegistrationRateLimit ||
  mongoose.model('VisitorRegistrationRateLimit', VisitorRegistrationRateLimitSchema);
