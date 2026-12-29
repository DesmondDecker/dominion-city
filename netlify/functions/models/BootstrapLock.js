const mongoose = require('mongoose');

const BootstrapLockSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    owner: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false }
);

module.exports =
  mongoose.models.BootstrapLock || mongoose.model('BootstrapLock', BootstrapLockSchema);
