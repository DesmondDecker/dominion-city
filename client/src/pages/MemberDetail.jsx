import { useEffect, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { getMember, updateMember, deleteMember } from '../lib/members';
import { getDB } from '../lib/db';
import { loadRangeCheckins } from '../lib/checkIn';
import { loadCallCenterQueue } from '../lib/callCenter';
import BranchPicker from '../components/BranchPicker';
import ConfirmDialog from '../components/ConfirmDialog';

const STATUS_BADGE = { member: 'good', 'at-risk': 'warn', visitor: 'new' };
const inputStyle = {
  width: '100%',
  padding: '8px 10px',
  border: '1px solid var(--line)',
  borderRadius: 8,
  fontSize: 14,
};

function formatDateOnly(value) {
  return value ? String(value).slice(0, 10) : '';
}

export default function MemberDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [member, setMember] = useState(null);
  const [branchNames, setBranchNames] = useState({});
  const [transferTo, setTransferTo] = useState('');
  const [transferring, setTransferring] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [attendanceHistory, setAttendanceHistory] = useState([]);
  const [attendanceHistoryError, setAttendanceHistoryError] = useState('');
  const [followUpTask, setFollowUpTask] = useState(null);
  const [followUpHistoryError, setFollowUpHistoryError] = useState('');

  useEffect(() => {
    getMember(id).then(setMember);
    loadBranchNames();
  }, [id]);

  useEffect(() => {
    if (!member) return undefined;
    let active = true;
    const end = new Date();
    const start = new Date(end);
    start.setFullYear(start.getFullYear() - 1);
    start.setHours(0, 0, 0, 0);

    loadRangeCheckins(member.branch, start.toISOString(), end.toISOString())
      .then((records) => {
        if (active) {
          setAttendanceHistory(
            records
              .filter((record) => String(record.member) === String(member._id))
              .sort((a, b) => new Date(b.serviceDate) - new Date(a.serviceDate))
          );
          setAttendanceHistoryError('');
        }
      })
      .catch((error) => {
        if (active) setAttendanceHistoryError(error.message || 'Could not load attendance history.');
      });

    return () => {
      active = false;
    };
  }, [member?._id, member?.branch]);

  useEffect(() => {
    if (!member) return undefined;
    let active = true;
    loadCallCenterQueue({ branchId: member.branch })
      .then(({ tasks }) => {
        if (!active) return;
        setFollowUpTask(tasks.find((task) => task.sourceKey === `member:${member._id}`) || null);
        setFollowUpHistoryError('');
      })
      .catch((error) => {
        if (active) setFollowUpHistoryError(error.message || 'Could not load follow-up history.');
      });
    return () => {
      active = false;
    };
  }, [member?._id, member?.branch]);

  async function loadBranchNames() {
    const db = await getDB();
    const branches = await db.getAll('branches');
    setBranchNames(Object.fromEntries(branches.map((b) => [b._id, b.name])));
  }

  async function handleStatusChange(status) {
    await updateMember(id, { status });
    setMember({ ...member, status });
  }

  async function handleTransfer() {
    if (!transferTo || transferTo === member.branch) return;
    setTransferring(true);
    await updateMember(id, { branch: transferTo });
    const fresh = await getMember(id);
    setMember(fresh);
    setTransferTo('');
    setTransferring(false);
  }

  async function handleEdit(form) {
    await updateMember(id, form);
    const fresh = await getMember(id);
    setMember(fresh);
    setShowEditModal(false);
  }

  async function handleDelete() {
    await deleteMember(id);
    setShowDeleteConfirm(false);
    navigate('/members');
  }

  if (!member) {
    return (
      <div>
        <h1>Member not found locally</h1>
        <p style={{ color: 'var(--ink-500)', marginTop: 8 }}>
          It may not have synced to this device yet.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
        <div>
          <h1>
            {member.firstName} {member.lastName}
          </h1>
          <div style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center' }}>
            <span className={`badge ${STATUS_BADGE[member.status] || 'new'}`}>{member.status}</span>
            <span style={{ fontSize: 13, color: 'var(--ink-500)' }}>{branchNames[member.branch] || 'Unknown branch'}</span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-secondary" onClick={() => setShowEditModal(true)}>
            Edit details
          </button>
          <button
            className="btn btn-secondary"
            style={{ color: 'var(--warn-text, #c0392b)' }}
            onClick={() => setShowDeleteConfirm(true)}
          >
            Delete member
          </button>
        </div>
      </div>

      {showEditModal && (
        <EditMemberModal
          member={member}
          onCancel={() => setShowEditModal(false)}
          onSubmit={handleEdit}
        />
      )}
      <ConfirmDialog
        open={showDeleteConfirm}
        title="Delete member?"
        message={`This removes "${member.firstName} ${member.lastName}" from the directory. Their attendance and service history may remain in audit records.`}
        confirmLabel="Delete member"
        onCancel={() => setShowDeleteConfirm(false)}
        onConfirm={handleDelete}
      />

      <div className="card" style={{ maxWidth: 480, marginBottom: 20 }}>
        <h2 style={{ marginBottom: 14 }}>Details</h2>
        <Row label="Phone" value={member.phone || '—'} />
        <Row label="Email" value={member.email || '—'} />
        <Row label="Date of birth" value={formatDateOnly(member.dateOfBirth) || '—'} />
        <Row label="Address" value={member.address || '—'} />
        <Row label="Occupation" value={member.occupation || '—'} />
        <Row label="Household" value={member.household || '—'} />
        <Row label="Joined" value={member.joinedAt ? new Date(member.joinedAt).toLocaleDateString() : '—'} />
        <Row label="Last attended" value={member.lastAttendedAt ? new Date(member.lastAttendedAt).toLocaleDateString() : '—'} />

        <div style={{ marginTop: 16, display: 'flex', gap: 8 }}>
          {['visitor', 'member', 'at-risk'].map((s) => (
            <button
              key={s}
              className={`btn ${member.status === s ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => handleStatusChange(s)}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <h2 style={{ marginBottom: 4 }}>Attendance history</h2>
        <p style={{ color: 'var(--ink-500)', fontSize: 13, marginBottom: 12 }}>
          {attendanceHistory.length} check-in{attendanceHistory.length === 1 ? '' : 's'} in the last 12 months
        </p>
        {attendanceHistoryError ? (
          <p role="alert" style={{ color: 'var(--warn-text)' }}>{attendanceHistoryError}</p>
        ) : attendanceHistory.length === 0 ? (
          <p style={{ color: 'var(--ink-500)' }}>No attendance recorded in the last 12 months.</p>
        ) : (
          <div className="table-scroll">
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--ink-500)', fontSize: 12 }}>
                  <th style={{ padding: '10px 12px' }}>Service date</th>
                  <th style={{ padding: '10px 12px' }}>Service</th>
                  <th style={{ padding: '10px 12px' }}>Recorded</th>
                </tr>
              </thead>
              <tbody>
                {attendanceHistory.slice(0, 25).map((record) => (
                  <tr key={record.clientEventId} style={{ borderTop: '1px solid var(--line)' }}>
                    <td style={{ padding: '10px 12px' }}>{new Date(record.serviceDate).toLocaleDateString()}</td>
                    <td style={{ padding: '10px 12px' }}>{record.serviceName || 'Sunday Service'}</td>
                    <td style={{ padding: '10px 12px' }}>{record.createdAt ? new Date(record.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <div>
            <h2 style={{ marginBottom: 4 }}>Follow-up history</h2>
            <p style={{ color: 'var(--ink-500)', fontSize: 13 }}>
              {followUpTask?.status === 'open'
                ? `Next action: ${followUpTask.reason || 'Follow-up'} · ${followUpTask.dueAt ? new Date(followUpTask.dueAt).toLocaleDateString() : 'No date set'}`
                : followUpTask?.status === 'completed' ? 'Follow-up resolved' : 'No follow-up activity recorded.'}
            </p>
          </div>
          <Link className="btn btn-primary" to={`/call-center?memberId=${encodeURIComponent(member._id)}`}>
            Schedule follow-up
          </Link>
        </div>
        {followUpHistoryError ? (
          <p role="alert" style={{ color: 'var(--warn-text)' }}>{followUpHistoryError}</p>
        ) : followUpTask?.interactions?.length ? (
          <div className="table-scroll">
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--ink-500)', fontSize: 12 }}>
                  <th style={{ padding: '10px 12px' }}>Contact date</th>
                  <th style={{ padding: '10px 12px' }}>Outcome</th>
                  <th style={{ padding: '10px 12px' }}>Notes</th>
                  <th style={{ padding: '10px 12px' }}>Next action</th>
                </tr>
              </thead>
              <tbody>
                {followUpTask.interactions.slice().reverse().slice(0, 25).map((interaction) => (
                  <tr key={interaction.clientEventId || interaction.calledAt} style={{ borderTop: '1px solid var(--line)' }}>
                    <td style={{ padding: '10px 12px' }}>{interaction.calledAt ? new Date(interaction.calledAt).toLocaleString() : '—'}</td>
                    <td style={{ padding: '10px 12px' }}>{interaction.outcome?.replaceAll('_', ' ') || '—'}</td>
                    <td style={{ padding: '10px 12px' }}>{interaction.notes || '—'}</td>
                    <td style={{ padding: '10px 12px' }}>{interaction.nextFollowUpAt ? new Date(interaction.nextFollowUpAt).toLocaleDateString() : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : !followUpHistoryError ? (
          <p style={{ color: 'var(--ink-500)' }}>No calls have been logged yet.</p>
        ) : null}
      </div>

      <div className="card" style={{ maxWidth: 480, marginBottom: 20 }}>
        <h2 style={{ marginBottom: 14 }}>Transfer branch</h2>
        <p style={{ fontSize: 13, color: 'var(--ink-500)', marginBottom: 12 }}>
          Currently at <strong>{branchNames[member.branch] || 'Unknown branch'}</strong>. Transferring — including
          across a border — is logged in their history below.
        </p>
        <div style={{ display: 'flex', gap: 8 }}>
          <div style={{ flex: 1 }}>
            <BranchPicker value={transferTo} onChange={setTransferTo} />
          </div>
          <button className="btn btn-primary" onClick={handleTransfer} disabled={!transferTo || transferring}>
            {transferring ? 'Transferring…' : 'Transfer'}
          </button>
        </div>
      </div>

      {member.transferHistory?.length > 0 && (
        <div className="card" style={{ maxWidth: 480 }}>
          <h2 style={{ marginBottom: 14 }}>Transfer history</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {member.transferHistory.map((t, i) => (
              <div key={i} style={{ fontSize: 13, borderTop: i > 0 ? '1px solid var(--line)' : 'none', paddingTop: i > 0 ? 8 : 0 }}>
                {branchNames[t.fromBranch] || 'Unknown'} → {branchNames[t.toBranch] || 'Unknown'}
                <span style={{ color: 'var(--ink-500)' }}> · {new Date(t.transferredAt).toLocaleDateString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function EditMemberModal({ member, onCancel, onSubmit }) {
  const [form, setForm] = useState({
    firstName: member.firstName || '',
    lastName: member.lastName || '',
    phone: member.phone || '',
    email: member.email || '',
    dateOfBirth: formatDateOnly(member.dateOfBirth),
    address: member.address || '',
    occupation: member.occupation || '',
    household: member.household || '',
  });

  return (
    <div className="card" style={{ marginBottom: 20, maxWidth: 480 }}>
      <h2 style={{ marginBottom: 14 }}>Edit member details</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 12, marginBottom: 14 }}>
        <div>
          <label style={{ display: 'block', fontSize: 12, color: 'var(--ink-500)', marginBottom: 4 }}>First name</label>
          <input
            style={inputStyle}
            value={form.firstName}
            onChange={(e) => setForm({ ...form, firstName: e.target.value })}
          />
        </div>
        <div>
          <label style={{ display: 'block', fontSize: 12, color: 'var(--ink-500)', marginBottom: 4 }}>Last name</label>
          <input
            style={inputStyle}
            value={form.lastName}
            onChange={(e) => setForm({ ...form, lastName: e.target.value })}
          />
        </div>
        <div>
          <label style={{ display: 'block', fontSize: 12, color: 'var(--ink-500)', marginBottom: 4 }}>Phone</label>
          <input
            style={inputStyle}
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
          />
        </div>
        <div>
          <label style={{ display: 'block', fontSize: 12, color: 'var(--ink-500)', marginBottom: 4 }}>Email</label>
          <input
            style={inputStyle}
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        </div>
        <div>
          <label style={{ display: 'block', fontSize: 12, color: 'var(--ink-500)', marginBottom: 4 }}>Date of birth</label>
          <input
            style={inputStyle}
            type="date"
            value={form.dateOfBirth}
            onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })}
          />
        </div>
        <div>
          <label style={{ display: 'block', fontSize: 12, color: 'var(--ink-500)', marginBottom: 4 }}>Occupation</label>
          <input
            style={inputStyle}
            value={form.occupation}
            onChange={(e) => setForm({ ...form, occupation: e.target.value })}
          />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <label style={{ display: 'block', fontSize: 12, color: 'var(--ink-500)', marginBottom: 4 }}>Address</label>
          <input
            style={inputStyle}
            value={form.address}
            onChange={(e) => setForm({ ...form, address: e.target.value })}
          />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <label style={{ display: 'block', fontSize: 12, color: 'var(--ink-500)', marginBottom: 4 }}>Household / Family</label>
          <input
            style={inputStyle}
            placeholder="e.g. Decker Family"
            value={form.household}
            onChange={(e) => setForm({ ...form, household: e.target.value })}
          />
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          className="btn btn-primary"
          onClick={() => onSubmit(form)}
          disabled={!form.firstName || !form.lastName}
        >
          Save changes
        </button>
        <button className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
      <span style={{ color: 'var(--ink-500)' }}>{label}</span>
      <span>{value}</span>
    </div>
  );
}
