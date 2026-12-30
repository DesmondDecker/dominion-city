const mongoose = require('mongoose');

// Monitoring history; MongoDB deletes entries after 14 days. No personal data.
const OpsEventSchema = new mongoose.Schema({
  kind: { type: String, enum: ['error', 'metric'], required: true },
  source: String,
  name: String,
  value: Number,
  createdAt: { type: Date, default: Date.now, expires: 14 * 86400 },
});

module.exports = mongoose.models.OpsEvent || mongoose.model('OpsEvent', OpsEventSchema);
