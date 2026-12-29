const mongoose = require('mongoose');

const AttendanceRegisterSchema = new mongoose.Schema(
  {
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    serviceName: { type: String, required: true, trim: true },
    serviceDate: { type: Date, required: true },
    serviceTime: { type: String, required: true },
    status: { type: String, enum: ['draft', 'finalized'], default: 'draft' },
    attendance: [
      {
        member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true },
        status: { type: String, enum: ['present', 'absent', 'unmarked'], required: true },
        updatedAt: { type: Date, required: true },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      },
    ],
    finalizedAt: Date,
    finalizedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    auditTrail: [
      {
        action: { type: String, required: true },
        member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', default: null },
        fromStatus: String,
        toStatus: String,
        changedAt: { type: Date, required: true },
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      },
    ],
  },
  { timestamps: true }
);

AttendanceRegisterSchema.index(
  { branch: 1, serviceDate: 1, serviceTime: 1, serviceName: 1 },
  { unique: true }
);

module.exports =
  mongoose.models.AttendanceRegister ||
  mongoose.model('AttendanceRegister', AttendanceRegisterSchema);
