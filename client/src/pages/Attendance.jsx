import { useEffect, useMemo, useState, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { createMember, loadMembers } from '../lib/members';
import { recordCheckIns, loadRangeCheckins } from '../lib/checkIn';
import { loadAttendanceRegister, saveAttendanceRegister } from '../lib/attendanceRegisters';
import { loadDepartments } from '../lib/departments';
import { loadBranches } from '../lib/branches';
import { syncOutbox } from '../lib/db';
import { getCurrentUser } from '../lib/session';
import BranchPicker from '../components/BranchPicker';
import { WeeklyAttendanceSheet } from './CheckIn';
import '../styles/attendance.css';

function dateBounds(date) {
  const start = new Date(`${date}T00:00:00`);
  const end = new Date(`${date}T23:59:59.999`);
  return { start: start.toISOString(), end: end.toISOString() };
}

function statusFromRegister(register, checkinMap) {
  const statuses = new Map((register?.attendance || []).map((row) => [String(row.member), row.status]));
  for (const memberId of checkinMap.keys()) statuses.set(String(memberId), 'present');
  return statuses;
}

function getRememberedBranch(user, requestedBranch) {
  const defaultBranch = user?.branches?.length === 1 ? user.branches[0] : '';
  const canAccess = (branch) => user?.role === 'national_admin' || user?.branches?.map(String).includes(String(branch));
  if (requestedBranch && canAccess(requestedBranch)) return requestedBranch;
  try {
    const remembered = localStorage.getItem(`attendance-branch:${user?.userId || 'staff'}`);
    if (remembered && canAccess(remembered)) return remembered;
  } catch {
    return defaultBranch;
  }
  return defaultBranch;
}

function getRecentServiceTemplates() {
  try {
    const templates = JSON.parse(localStorage.getItem('attendance-service-templates') || '[]');
    return Array.isArray(templates)
      ? templates.filter((item) => item && typeof item.name === 'string' && typeof item.time === 'string').slice(0, 5)
      : [];
  } catch {
    return [];
  }
}

export default function Attendance() {
  const user = getCurrentUser();
  const [searchParams] = useSearchParams();
  const [mode, setMode] = useState('register');
  const [branchId, setBranchId] = useState(() => getRememberedBranch(user, searchParams.get('branchId')));
  const [serviceDate, setServiceDate] = useState(() => {
    const requested = searchParams.get('serviceDate');
    if (requested && /^\d{4}-\d{2}-\d{2}$/.test(requested)) return requested;
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  });
  const [serviceTime, setServiceTime] = useState(() => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(searchParams.get('serviceTime') || '') ? searchParams.get('serviceTime') : '09:00');
  const [serviceName, setServiceName] = useState(() => (searchParams.get('serviceName') || 'Sunday Service').slice(0, 120));
  const [recentServices, setRecentServices] = useState(getRecentServiceTemplates);
  const [members, setMembers] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [branchNames, setBranchNames] = useState({});
  const [register, setRegister] = useState(null);
  const [checkins, setCheckins] = useState(new Map());
  const [statuses, setStatuses] = useState(new Map());
  const [query, setQuery] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [memberStatusFilter, setMemberStatusFilter] = useState('');
  const [attendanceFilter, setAttendanceFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [visitorFormOpen, setVisitorFormOpen] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [finalizationOpen, setFinalizationOpen] = useState(false);
  const [changes, setChanges] = useState(0); // marks made by the user
  const [undoStatuses, setUndoStatuses] = useState(null);
  const savedChanges = useRef(0);

  function changeBranch(nextBranchId) {
    setBranchId(nextBranchId);
    if (!nextBranchId) return;
    try {
      localStorage.setItem(`attendance-branch:${user?.userId || 'staff'}`, nextBranchId);
    } catch {
      // Branch selection remains available for this visit if storage is unavailable.
    }
  }

  function rememberServiceTemplate() {
    const template = { name: serviceName.trim(), time: serviceTime };
    const next = [template, ...recentServices.filter((item) => item.name !== template.name || item.time !== template.time)].slice(0, 5);
    setRecentServices(next);
    try {
      localStorage.setItem('attendance-service-templates', JSON.stringify(next));
    } catch {
      // Template selection remains available for this visit if storage is unavailable.
    }
  }

  useEffect(() => {
    loadBranches().then((items) => {
      setBranchNames(Object.fromEntries(items.map((item) => [item._id, item.name])));
    }).catch((loadError) => setError(loadError.message));
    loadDepartments().then(setDepartments).catch((loadError) => setError(loadError.message));
  }, []);

  useEffect(() => {
    if (!branchId) {
      setMembers([]);
      setCheckins(new Map());
      setStatuses(new Map());
      setRegister(null);
      return;
    }
    if (!serviceDate || !serviceName.trim() || !serviceTime) {
      setLoading(false);
      return;
    }

    savedChanges.current = changes;
    setUndoStatuses(null);
    let active = true;
    const timeout = setTimeout(() => {
      setLoading(true);
      setError('');
      setNotice('');

      async function refresh() {
        const bounds = dateBounds(serviceDate);
        const identity = { branchId, serviceDate, serviceTime, serviceName: serviceName.trim() };
        const [attendanceRegister, rawCheckins] = await Promise.all([
          loadAttendanceRegister(identity),
          loadRangeCheckins(branchId, bounds.start, bounds.end, identity.serviceName, identity.serviceTime),
        ]);
        if (!active) return;

        const checkinMap = new Map();
        for (const checkin of rawCheckins) {
          checkinMap.set(String(checkin.member), checkin);
        }
        setRegister(attendanceRegister);
        setCheckins(checkinMap);
        setStatuses(statusFromRegister(attendanceRegister, checkinMap));
      }

      refresh()
        .catch((loadError) => {
          if (active) setError(loadError.message || 'Could not load attendance register.');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [branchId, serviceDate, serviceTime, serviceName]);

  useEffect(() => {
    if (!branchId) return undefined;
    let active = true;
    loadMembers({ branchId })
      .then((memberList) => {
        if (!active) return;
        const branchMembers = memberList.filter((member) => member.branch === branchId);
        setMembers(branchMembers);
        setStatuses((previous) => {
          const next = new Map(previous);
          for (const member of branchMembers) {
            const memberId = String(member._id);
            if (!next.has(memberId)) {
              next.set(
                memberId,
                checkins.has(memberId)
                  ? 'present'
                  : register?.attendance?.find((row) => String(row.member) === memberId)?.status || 'unmarked'
              );
            }
          }
          return next;
        });
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || 'Could not load branch members.');
      });
    return () => {
      active = false;
    };
  }, [branchId]);

  useEffect(() => {
    function updateCachedRoster(event) {
      if (String(event.detail?.branchId) === String(branchId)) {
        setMembers(event.detail.members);
      }
    }
    window.addEventListener('dominion:members-refreshed', updateCachedRoster);
    return () => window.removeEventListener('dominion:members-refreshed', updateCachedRoster);
  }, [branchId]);

  useEffect(() => {
    if (!branchId) return undefined;
    let active = true;
    async function refreshAfterSync() {
      try {
        await syncOutbox();
        const memberList = await loadMembers({ branchId });
        if (active) setMembers(memberList.filter((member) => member.branch === branchId));
      } catch (loadError) {
        if (active) setError(loadError.message || 'Could not refresh branch members.');
      }
    }
    window.addEventListener('online', refreshAfterSync);
    return () => {
      active = false;
      window.removeEventListener('online', refreshAfterSync);
    };
  }, [branchId]);

  const visibleMembers = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return members.filter((member) => {
      const matchesQuery =
        !needle ||
        `${member.firstName} ${member.lastName}`.toLowerCase().includes(needle) ||
        String(member._id).toLowerCase().includes(needle) ||
        (member.phone || '').toLowerCase().includes(needle);
      const matchesDepartment = !departmentFilter || (member.departments || []).some((id) => String(id) === departmentFilter);
      const matchesStatus = !memberStatusFilter || member.status === memberStatusFilter;
      const attendanceStatus = statuses.get(String(member._id)) || 'unmarked';
      const matchesAttendance = !attendanceFilter || attendanceStatus === attendanceFilter;
      return matchesQuery && matchesDepartment && matchesStatus && matchesAttendance;
    });
  }, [members, query, departmentFilter, memberStatusFilter, attendanceFilter, statuses]);

  const counts = useMemo(() => {
    let present = 0;
    let absent = 0;
    let visitors = 0;
    for (const member of members) {
      const status = statuses.get(String(member._id)) || 'unmarked';
      if (status === 'present') {
        present++;
        if (member.status === 'visitor') visitors++;
      }
      if (status === 'absent') absent++;
    }
    return { present, absent, visitors, unmarked: members.length - present - absent };
  }, [members, statuses]);
  const serviceIsReady = Boolean(branchId && serviceDate && serviceTime && serviceName.trim());
  const sessionStarted = Boolean(
    register &&
    String(register.branch) === String(branchId) &&
    register.serviceName === serviceName.trim() &&
    String(register.serviceDate).slice(0, 10) === serviceDate &&
    register.serviceTime === serviceTime
  );
  const attendanceRate = members.length ? Math.round((counts.present / members.length) * 100) : 0;
  const finalizationAbsentees = members.filter((member) =>
    !member.pendingSync &&
    !String(member._id).startsWith('local-') &&
    (statuses.get(String(member._id)) || 'unmarked') !== 'present'
  );

  async function startService() {
    if (!serviceIsReady) {
      setError('Choose a branch, event or service name, date, and start time first.');
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const started = await saveAttendanceRegister({
        identity: { branchId, serviceDate, serviceTime, serviceName: serviceName.trim() },
        status: 'draft',
        attendance: [],
      });
      rememberServiceTemplate();
      setRegister(started);
      setNotice(
        started.pendingSync || !navigator.onLine
          ? 'Service created on this device. Attendance will sync when your connection returns.'
          : 'Service created. You can now mark members and visitors present.'
      );
    } catch (startError) {
      setError(startError.message || 'Could not create this service.');
    } finally {
      setSaving(false);
    }
  }

  function updateStatus(memberId, status) {
    setStatuses((previous) => new Map(previous).set(String(memberId), status));
    setChanges((n) => n + 1);
    setNotice('');
  }

  function markAllPresent() {
    setUndoStatuses(statuses);
    setChanges((n) => n + 1);
    setStatuses((previous) => {
      const next = new Map(previous);
      for (const member of visibleMembers) {
        if (!member.pendingSync && !String(member._id).startsWith('local-')) {
          next.set(String(member._id), 'present');
        }
      }
      return next;
    });
    setNotice('');
  }

  function undoMarkAll() {
    setStatuses(undoStatuses);
    setUndoStatuses(null);
    setChanges((n) => n + 1);
  }

  // Draft marks save themselves, so a refresh or closed tab doesn't lose them.
  // Finalized registers still need an explicit save.
  useEffect(() => {
    if (!sessionStarted || register?.status === 'finalized' || saving || loading) return undefined;
    if (changes === savedChanges.current) return undefined;
    const timer = setTimeout(() => saveRegister(false), 1500);
    return () => clearTimeout(timer);
  }, [changes, saving, loading, sessionStarted]);

  function markOnEnter(event) {
    if (event.key !== 'Enter' || !sessionStarted || !query.trim() || visibleMembers.length !== 1) return;
    event.preventDefault();
    const [match] = visibleMembers;
    if (match.pendingSync || String(match._id).startsWith('local-')) return;
    updateStatus(match._id, 'present');
    setQuery('');
  }

  const followUps = register?.status === 'finalized'
    ? members
        .filter((m) => !m.pendingSync && !String(m._id).startsWith('local-'))
        .map((m) => ({ member: m, status: statuses.get(String(m._id)) }))
        .filter(({ member, status }) => status === 'absent' || (status === 'present' && member.status === 'visitor'))
        .sort((a, b) => Number(b.member.status === 'visitor') - Number(a.member.status === 'visitor'))
    : [];

  async function saveRegister(finalize = false) {
    savedChanges.current = changes;
    if (!serviceIsReady) {
      setError('Select a branch, service, date, and start time before saving.');
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const eligibleMembers = members.filter((member) => !member.pendingSync && !String(member._id).startsWith('local-'));
      const eligibleIds = new Set(eligibleMembers.map((member) => String(member._id)));
      const nextStatuses = new Map(statuses);
      if (finalize) {
        for (const member of eligibleMembers) {
          if (nextStatuses.get(String(member._id)) !== 'present') nextStatuses.set(String(member._id), 'absent');
        }
      }

      const attendance = eligibleMembers.map((member) => ({
        member: member._id,
        status: nextStatuses.get(String(member._id)) || 'unmarked',
      }));
      const targetStatus = finalize || register?.status === 'finalized' ? 'finalized' : 'draft';
      const attendanceEvents = [];

      for (const member of eligibleMembers) {
        const memberId = String(member._id);
        const previous = checkins.get(memberId);
        const nextStatus = nextStatuses.get(memberId) || 'unmarked';
        if (nextStatus === 'present' && !previous) {
          const serviceAt = new Date(`${serviceDate}T${serviceTime}:00`).toISOString();
          attendanceEvents.push({
            branch: branchId,
            member: memberId,
            event: null,
            serviceDate: serviceAt,
            serviceName: serviceName.trim(),
            serviceTime,
            checkedInBy: user?.userId,
            device: navigator.userAgent,
            reversalOf: null,
          });
        } else if (nextStatus !== 'present' && previous) {
          attendanceEvents.push({
            branch: branchId,
            member: memberId,
            event: previous.event || null,
            serviceName: serviceName.trim(),
            serviceTime,
            serviceDate: previous.serviceDate,
            checkedInBy: user?.userId,
            device: navigator.userAgent,
            reversalOf: previous.clientEventId,
          });
        }
      }

      const records = attendanceEvents.length ? await recordCheckIns(attendanceEvents) : [];
      const nextCheckins = new Map(checkins);
      for (const record of records) {
        if (record.reversalOf) nextCheckins.delete(String(record.member));
        else nextCheckins.set(String(record.member), record);
      }

      const saved = await saveAttendanceRegister({
        identity: { branchId, serviceDate, serviceTime, serviceName: serviceName.trim() },
        status: targetStatus,
        attendance,
      });
      rememberServiceTemplate();
      setRegister(saved);
      // A draft save must not overwrite marks made while it was running.
      if (finalize) {
        setStatuses(nextStatuses);
        setUndoStatuses(null);
      }
      setCheckins(nextCheckins);
      setNotice(
        !navigator.onLine || saved.pendingSync
          ? finalize
            ? `Register finalized locally: ${counts.present} present, ${finalizationAbsentees.length} absent. Audit changes will sync when your connection returns.`
            : 'Attendance saved on this device. It will sync when your connection returns.'
          : targetStatus === 'finalized'
            ? `Register finalized: ${counts.present} present, ${finalizationAbsentees.length} absent. This action is recorded in the audit trail.`
            : 'Attendance saved. Unchecked members remain unmarked.'
      );
      if (finalize) setFinalizationOpen(false);
      if (members.some((member) => !eligibleIds.has(String(member._id)))) {
        setNotice((current) => `${current} A newly added visitor is still syncing and was not included yet.`);
      }
    } catch (saveError) {
      setError(saveError.message || 'Could not save attendance.');
    } finally {
      setSaving(false);
    }
  }

  async function addVisitor(form) {
    setError('');
    setNotice('');
    try {
      let visitor = await createMember({
        ...form,
        branch: branchId,
        status: 'visitor',
      });
      if (navigator.onLine) {
        await syncOutbox();
        const memberList = await loadMembers({ branchId });
        const syncedVisitor = memberList.find(
          (member) =>
            member.branch === branchId &&
            member.firstName === form.firstName &&
            member.lastName === form.lastName &&
            (member.phone || '') === (form.phone || '')
        );
        if (syncedVisitor) visitor = syncedVisitor;
      }
      setMembers((previous) => [...previous, visitor]);
      setStatuses((previous) => new Map(previous).set(String(visitor._id), 'unmarked'));
      setVisitorFormOpen(false);
      setNotice(
        visitor.pendingSync || String(visitor._id).startsWith('local-')
          ? 'Visitor added on this device. Their attendance can be marked after the record syncs.'
          : 'Visitor added. Mark their attendance using the checkbox.'
      );
    } catch (createError) {
      setError(createError.message || 'Could not add visitor.');
    }
  }

  function exportRegister() {
    const rows = [
      ['Name', 'Member ID', 'Branch', 'Department', 'Membership status', 'Attendance'],
      ...visibleMembers.map((member) => [
        `${member.firstName} ${member.lastName}`,
        member._id,
        branchNames[member.branch] || '',
        (member.departments || [])
          .map((id) => departments.find((department) => String(department._id) === String(id))?.name)
          .filter(Boolean)
          .join('; '),
        member.status || '',
        statuses.get(String(member._id)) || 'unmarked',
      ]),
    ];
    const csv = rows.map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    link.download = `attendance-${serviceDate}-${serviceName.trim().replaceAll(/\s+/g, '-').toLowerCase()}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  return (
    <div className="attendance-register">
      <header className="attendance-page-header">
        <div className="attendance-heading">
          <div className="attendance-heading-copy">
            <span className="attendance-eyebrow">SERVICE MANAGEMENT</span>
            <h1>Attendance Register</h1>
            <p>Keep track of today’s service and member attendance.</p>
            <div className="attendance-breadcrumb">
              {serviceName || 'Select a service'} · {serviceDate ? new Date(`${serviceDate}T00:00:00`).toLocaleDateString() : 'Select a date'} · {serviceTime} · {branchNames[branchId] || 'Select a branch'}
            </div>
          </div>
          <div className="attendance-header-actions attendance-no-print">
            <div className="attendance-branch-picker">
              <span className="attendance-field-label">YOUR BRANCH</span>
              <BranchPicker value={branchId} onChange={changeBranch} />
            </div>
            <button className="btn btn-secondary" onClick={exportRegister} aria-label="Export attendance register">
              <AttendanceIcon name="download" />
              Export
            </button>
          </div>
        </div>

        <div className="attendance-tabs attendance-no-print" role="tablist" aria-label="Attendance views">
          <button role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'active' : ''} onClick={() => setMode('register')}>
            Register
          </button>
          <button role="tab" aria-selected={mode === 'history'} className={mode === 'history' ? 'active' : ''} onClick={() => setMode('history')}>
            Attendance history
          </button>
        </div>
      </header>

      {mode === 'history' ? (
        branchId ? (
          <WeeklyAttendanceSheet branchId={branchId} userId={user?.userId} />
        ) : (
          <p style={{ color: 'var(--ink-500)' }}>Select a branch to view its attendance history.</p>
        )
      ) : (
        <>
          {!branchId ? (
            <p style={{ color: 'var(--ink-500)' }}>Select a branch to start marking attendance.</p>
          ) : (
            <>
              <section className="attendance-session card attendance-no-print" aria-label="Service details">
                <div className="attendance-session-heading">
                  <span className="attendance-session-icon"><AttendanceIcon name="calendar" /></span>
                  <span><small className="attendance-eyebrow">SERVICE SESSION</small><strong>Create a service</strong></span>
                </div>
                <label>
                  <span>Event / service name</span>
                  {recentServices.length > 0 && (
                    <select
                      className="attendance-input"
                      aria-label="Use a recent service template"
                      defaultValue=""
                      onChange={(event) => {
                        const template = recentServices[Number(event.target.value)];
                        if (template) {
                          setServiceName(template.name);
                          setServiceTime(template.time);
                        }
                        event.target.value = '';
                      }}
                    >
                      <option value="">Use a recent service template</option>
                      {recentServices.map((template, index) => (
                        <option key={`${template.name}-${template.time}`} value={index}>{template.name} · {template.time}</option>
                      ))}
                    </select>
                  )}
                  <input
                    className="attendance-input"
                    list="attendance-service-suggestions"
                    placeholder="e.g. Sunday Service or Youth Conference"
                    required
                    maxLength={120}
                    value={serviceName}
                    onChange={(event) => setServiceName(event.target.value)}
                  />
                  <datalist id="attendance-service-suggestions">
                    <option value="Sunday Service" />
                    <option value="Midweek Service" />
                    <option value="Special Service" />
                    <option value="Prayer Meeting" />
                    <option value="Youth Service" />
                  </datalist>
                </label>
                <label>
                  <span>Attendance date</span>
                  <input className="attendance-input" type="date" required value={serviceDate} onChange={(event) => setServiceDate(event.target.value)} />
                </label>
                <label>
                  <span>Start time</span>
                  <input className="attendance-input" type="time" required value={serviceTime} onChange={(event) => setServiceTime(event.target.value)} />
                </label>
                <span className={`attendance-register-state ${register?.status === 'finalized' ? 'finalized' : ''}`}>
                  <i aria-hidden="true" />
                  {register?.status === 'finalized' ? 'Finalized' : sessionStarted ? 'In progress' : 'Not created'}
                </span>
                {!sessionStarted && (
                  <button className="btn btn-primary attendance-start-service" onClick={startService} disabled={saving || loading || !serviceIsReady}>
                    {saving ? 'Creating…' : 'Create service'}
                  </button>
                )}
              </section>

              <section className="attendance-summary" aria-label="Attendance totals">
                <div className="attendance-stat card">
                  <div className="attendance-stat-top"><span className="attendance-stat-icon blue"><AttendanceIcon name="users" /></span><span className="attendance-stat-label">Total registered</span></div>
                  <strong className="attendance-stat-value">{members.length}</strong>
                  <span className="attendance-stat-note">Members and visitors in this branch</span>
                </div>
                <div className="attendance-stat card">
                  <div className="attendance-stat-top"><span className="attendance-stat-icon green"><AttendanceIcon name="check" /></span><span className="attendance-stat-label">Present today</span></div>
                  <strong className="attendance-stat-value">{counts.present}</strong>
                  <div className="attendance-stat-progress"><span style={{ width: `${attendanceRate}%` }} /></div>
                  <span className="attendance-stat-note">{attendanceRate}% of registered members</span>
                </div>
                <div className="attendance-stat card">
                  <div className="attendance-stat-top"><span className="attendance-stat-icon amber"><AttendanceIcon name="spark" /></span><span className="attendance-stat-label">Visitors present</span></div>
                  <strong className="attendance-stat-value">{counts.visitors}</strong>
                  <span className="attendance-stat-note">First-time visitors checked in</span>
                </div>
                <div className="attendance-stat card">
                  <div className="attendance-stat-top"><span className="attendance-stat-icon slate"><AttendanceIcon name="clock" /></span><span className="attendance-stat-label">{register?.status === 'finalized' ? 'Absent' : 'Not yet marked'}</span></div>
                  <strong className="attendance-stat-value">{register?.status === 'finalized' ? counts.absent : counts.unmarked}</strong>
                  <span className="attendance-stat-note">{register?.status === 'finalized' ? 'After register finalization' : 'Unchecked members stay unmarked'}</span>
                </div>
              </section>

              {error && <div className="attendance-error" role="alert">{error}</div>}
              {notice && <div className="attendance-notice" role="status">{notice}</div>}
              {undoStatuses && register?.status !== 'finalized' && (
                <button type="button" className="btn btn-secondary attendance-no-print" onClick={undoMarkAll}>Undo mark all</button>
              )}
              {followUps.length > 0 && (
                <details className="sync-issues attendance-no-print" open>
                  <summary>Follow up next ({followUps.length})</summary>
                  <ul>
                    {followUps.slice(0, 10).map(({ member, status }) => (
                      <li key={member._id}>
                        <div>
                          <Link to={`/members/${encodeURIComponent(memberId)}`} className="attendance-member-profile-link">
                            {member.firstName} {member.lastName}
                          </Link>
                          <span>{status === 'present' ? 'Visitor who attended' : 'Absent'}{member.phone ? ` · ${member.phone}` : ''}</span>
                        </div>
                        <Link to={`/call-center?memberId=${encodeURIComponent(member._id)}`} className="attendance-follow-up-link">Follow up</Link>
                      </li>
                    ))}
                  </ul>
                  {followUps.length > 10 && <Link to="/call-center">Open the Call Centre for the rest</Link>}
                </details>
              )}

              {visitorFormOpen && (
                <VisitorForm branchId={branchId} onCancel={() => setVisitorFormOpen(false)} onSubmit={addVisitor} />
              )}

              <section className="attendance-list-card card">
                <div className="attendance-list-heading">
                  <div>
                    <h2>Members &amp; visitors</h2>
                    <p>{serviceName} <span>·</span> {serviceDate ? new Date(`${serviceDate}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : 'Select a date'} <span>·</span> {serviceTime}</p>
                  </div>
                  <div className="attendance-actions attendance-no-print">
                    <button className="btn btn-secondary" onClick={markAllPresent} disabled={loading || !sessionStarted || visibleMembers.length === 0}>
                      <AttendanceIcon name="check" />
                      Mark all present
                    </button>
                    <button className="btn btn-primary" onClick={() => setVisitorFormOpen((open) => !open)} disabled={!sessionStarted}>
                      <AttendanceIcon name="userPlus" />
                      Add visitor
                    </button>
                  </div>
                </div>

                <div className="attendance-list-toolbar attendance-no-print">
                  <label className="attendance-search">
                    <AttendanceIcon name="search" />
                    <input value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={markOnEnter} placeholder="Type a name, press Enter to mark present" aria-label="Search members by name or ID" />
                    {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search">×</button>}
                  </label>
                  <label className="attendance-filter-select">
                    <span className="attendance-field-label">DEPARTMENT</span>
                    <select className="attendance-input" value={departmentFilter} onChange={(event) => setDepartmentFilter(event.target.value)}>
                      <option value="">All departments</option>
                      {departments.map((department) => <option key={department._id} value={department._id}>{department.name}</option>)}
                    </select>
                  </label>
                  <label className="attendance-filter-select">
                    <span className="attendance-field-label">MEMBER TYPE</span>
                    <select className="attendance-input" value={memberStatusFilter} onChange={(event) => setMemberStatusFilter(event.target.value)}>
                      <option value="">All members</option>
                      <option value="member">Members</option>
                      <option value="visitor">Visitors</option>
                      <option value="at-risk">At-risk</option>
                    </select>
                  </label>
                  <button className="attendance-print-button" onClick={() => window.print()} aria-label="Print register">
                    <AttendanceIcon name="printer" />
                  </button>
                </div>

                <div className="attendance-status-filters attendance-no-print" role="group" aria-label="Filter by attendance">
                  <button className={!attendanceFilter ? 'active' : ''} onClick={() => setAttendanceFilter('')}>All <span>{members.length}</span></button>
                  <button className={attendanceFilter === 'present' ? 'active' : ''} onClick={() => setAttendanceFilter('present')}>Present <span>{counts.present}</span></button>
                  <button className={attendanceFilter === 'unmarked' ? 'active' : ''} onClick={() => setAttendanceFilter('unmarked')}>Unmarked <span>{counts.unmarked}</span></button>
                  {register?.status === 'finalized' && <button className={attendanceFilter === 'absent' ? 'active' : ''} onClick={() => setAttendanceFilter('absent')}>Absent <span>{counts.absent}</span></button>}
                </div>

                <div className="table-scroll attendance-table-wrap">
                {loading ? (
                  <p style={{ padding: 20, color: 'var(--ink-500)' }}>Loading register…</p>
                ) : (
                  <table className="attendance-table">
                    <thead>
                      <tr>
                        <th className="attendance-number-column">#</th>
                        <th>PERSON</th>
                        <th>PERSON ID</th>
                        <th>BRANCH</th>
                        <th>DEPARTMENT</th>
                        <th>CHECK-IN TIME</th>
                        <th>STATUS</th>
                        <th>FOLLOW-UP</th>
                        <th className="attendance-checkbox-heading">PRESENT</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleMembers.length === 0 ? (
                        <tr><td colSpan={9} className="attendance-empty-row">{query || departmentFilter || memberStatusFilter || attendanceFilter ? 'No members match your filters.' : 'No members registered for this branch yet.'}</td></tr>
                      ) : visibleMembers.map((member) => {
                        const memberId = String(member._id);
                        const status = statuses.get(memberId) || 'unmarked';
                        const departmentNames = (member.departments || [])
                          .map((id) => departments.find((department) => String(department._id) === String(id))?.name)
                          .filter(Boolean);
                        const pending = member.pendingSync || memberId.startsWith('local-');
                        const checkin = checkins.get(memberId);
                        return (
                          <tr key={member._id}>
                            <td className="attendance-number-column">
                              <span className="attendance-avatar">{String(member.firstName || '?').slice(0, 1).toUpperCase()}{String(member.lastName || '').slice(0, 1).toUpperCase()}</span>
                            </td>
                            <td className="attendance-member-cell">
                              <strong>{member.firstName} {member.lastName}</strong>
                              <small>{member.status === 'visitor' ? 'Visitor' : member.status === 'at-risk' ? 'At-risk member' : 'Member'}{member.phone ? ` · ${member.phone}` : ''}</small>
                              {pending && <span className="badge new" style={{ marginLeft: 8 }}>syncing</span>}
                            </td>
                            <td className="attendance-id-cell">{member.memberId || String(member._id).slice(-8).toUpperCase()}</td>
                            <td>{branchNames[member.branch] || branchNames[branchId] || '—'}</td>
                            <td>{departmentNames.join(', ') || '—'}</td>
                            <td>{checkin?.serviceDate ? new Date(checkin.serviceDate).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—'}</td>
                            <td><span className={`attendance-status ${status}`}>{status === 'present' ? 'Present' : status === 'absent' ? 'Absent' : 'Unmarked'}</span></td>
                            <td>
                              {pending ? <span className="attendance-footer-note">Available after sync</span>
                                : register?.status === 'finalized' &&
                                  (status === 'absent' || (status === 'present' && member.status === 'visitor'))
                                  ? <Link to={`/call-center?memberId=${encodeURIComponent(memberId)}`} className="attendance-follow-up-link">Follow up</Link>
                                  : '—'}
                            </td>
                            <td className="attendance-checkbox-cell">
                              <label className="attendance-checkbox-label">
                                <input
                                  type="checkbox"
                                  checked={status === 'present'}
                                  disabled={pending || saving || !sessionStarted}
                                  onChange={(event) => updateStatus(memberId, event.target.checked ? 'present' : register?.status === 'finalized' ? 'absent' : 'unmarked')}
                                  aria-label={`Mark ${member.firstName} ${member.lastName} present`}
                                />
                              </label>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

                <footer className="attendance-list-footer attendance-no-print">
                  <span>Showing <strong>{visibleMembers.length}</strong> of <strong>{members.length}</strong> members</span>
                  <span className="attendance-footer-note">{register?.status === 'finalized' ? 'Register finalized' : 'Unchecked members remain unmarked until finalized'}</span>
                </footer>
              </section>

              <footer className="attendance-save-bar attendance-no-print">
                <div className="attendance-actions">
                  <button className="btn btn-secondary" onClick={() => saveRegister(false)} disabled={saving || loading || !sessionStarted}>
                    {saving ? 'Saving…' : 'Save Attendance'}
                  </button>
                  {register?.status !== 'finalized' && (
                    <button className="btn btn-primary" onClick={() => setFinalizationOpen(true)} disabled={saving || loading || !sessionStarted}>
                      Finalize Register
                    </button>
                  )}
                </div>
              </footer>
            </>
          )}
        </>
      )}
      {finalizationOpen && (
        <div className="attendance-confirm-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !saving) setFinalizationOpen(false);
        }}>
          <section className="attendance-confirm-modal card" role="dialog" aria-modal="true" aria-labelledby="finalize-attendance-title">
            <div className="attendance-confirm-heading">
              <div>
                <span className="attendance-eyebrow">REVIEW BEFORE FINALIZING</span>
                <h2 id="finalize-attendance-title">Finalize this register?</h2>
                <p>{serviceName} · {serviceDate} · {branchNames[branchId] || 'Selected branch'}</p>
              </div>
              <button type="button" className="attendance-confirm-close" onClick={() => setFinalizationOpen(false)} disabled={saving} aria-label="Close">×</button>
            </div>
            <p>{counts.present} present. The following {finalizationAbsentees.length} unmarked person{finalizationAbsentees.length === 1 ? '' : 's'} will be recorded as absent.</p>
            <div className="attendance-finalization-preview" aria-label="People to be marked absent">
              {finalizationAbsentees.length ? (
                <ul>{finalizationAbsentees.map((member) => <li key={member._id}>{member.firstName} {member.lastName}</li>)}</ul>
              ) : <p>No unmarked people will be changed to absent.</p>}
            </div>
            <div className="attendance-confirm-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setFinalizationOpen(false)} disabled={saving}>Keep editing</button>
              <button type="button" className="btn btn-primary" onClick={() => saveRegister(true)} disabled={saving}>
                {saving ? 'Finalizing…' : 'Confirm and finalize'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function AttendanceIcon({ name }) {
  const paths = {
    download: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5" /><path d="M12 15V3" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 11h18" /></>,
    users: <><path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="10" cy="7" r="4" /><path d="M20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
    check: <><path d="m5 12 4 4L19 6" /></>,
    spark: <><path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3Z" /><path d="m19 14 1 2.5 2.5 1-2.5 1L19 21l-1-2.5-2.5-1 2.5-1 1-2.5Z" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    userPlus: <><path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="10" cy="7" r="4" /><path d="M19 8v6M22 11h-6" /></>,
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
    printer: <><path d="M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /><path d="M6 14h12v7H6z" /><path d="M18 12h.01" /></>,
  };
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}

function VisitorForm({ branchId, onCancel, onSubmit }) {
  const [form, setForm] = useState({ firstName: '', lastName: '', phone: '' });
  return (
    <form
      className="card attendance-controls"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(form);
      }}
    >
      <label>
        <span>First name</span>
        <input className="attendance-input" required value={form.firstName} onChange={(event) => setForm({ ...form, firstName: event.target.value })} />
      </label>
      <label>
        <span>Last name</span>
        <input className="attendance-input" required value={form.lastName} onChange={(event) => setForm({ ...form, lastName: event.target.value })} />
      </label>
      <label>
        <span>Phone (optional)</span>
        <input className="attendance-input" type="tel" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} />
      </label>
      <input type="hidden" value={branchId} readOnly />
      <div className="attendance-actions">
        <button className="btn btn-primary" type="submit">Register visitor</button>
        <button className="btn btn-secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
