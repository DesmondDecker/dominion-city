const mongoose = require('mongoose');

const CallInteractionSchema = new mongoose.Schema(
  {
    clientEventId: { type: String, required: true },
    calledAt: { type: Date, required: true, default: Date.now },
    calledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    outcome: {
      type: String,
      enum: ['no_answer', 'reached', 'voicemail', 'follow_up', 'resolved', 'wrong_number'],
      required: true,
    },
    notes: { type: String, maxlength: 2000 },
    nextFollowUpAt: Date,
  },
  { _id: false }
);

const CallCenterTaskSchema = new mongoose.Schema(
  {
    sourceKey: { type: String, required: true, unique: true },
    sourceType: { type: String, enum: ['member', 'evangelism_contact'], required: true },
    sourceId: { type: String, required: true },
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null },
    name: { type: String, required: true },
    phone: String,
    location: String,
    reason: { type: String, required: true },
    outreachOutcome: String,
    status: { type: String, enum: ['open', 'completed'], default: 'open' },
    dueAt: Date,
    interactions: { type: [CallInteractionSchema], default: [] },
    statusHistory: {
      type: [{
        status: { type: String, enum: ['open', 'completed'], required: true },
        changedAt: { type: Date, required: true },
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        reason: { type: String, required: true },
      }],
      default: [],
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

CallCenterTaskSchema.index({ branch: 1, status: 1, dueAt: 1 });

module.exports =
  mongoose.models.CallCenterTask ||
  mongoose.model('CallCenterTask', CallCenterTaskSchema);
