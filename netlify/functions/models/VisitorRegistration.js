const mongoose = require('mongoose');

const VisitorRegistrationSchema = new mongoose.Schema(
  {
    submissionId: { type: String, required: true, unique: true },
    church: { type: mongoose.Schema.Types.ObjectId, ref: 'Church', required: true },
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    firstName: { type: String, required: true, trim: true, maxlength: 120 },
    lastName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, trim: true, maxlength: 80 },
    email: { type: String, trim: true, lowercase: true, maxlength: 254 },
    contactPreference: { type: String, enum: ['phone', 'whatsapp', 'email'], required: true },
    contactConsentAt: { type: Date, required: true },
    source: { type: String, enum: ['qr'], default: 'qr' },
    status: { type: String, enum: ['pending', 'approved', 'declined'], default: 'pending' },
    convertedMember: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', default: null },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

VisitorRegistrationSchema.index({ branch: 1, status: 1, createdAt: -1 });

module.exports =
  mongoose.models.VisitorRegistration ||
  mongoose.model('VisitorRegistration', VisitorRegistrationSchema);
