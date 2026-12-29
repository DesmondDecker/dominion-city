import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getDB, getOutboxStatus } from '../lib/db';
import { loadBranchOverview } from '../lib/branchOverview';
import { loadCallCenterQueue } from '../lib/callCenter';
import { loadAttendanceRegistersForDay } from '../lib/attendanceRegisters';
import { loadMembers } from '../lib/members';
import { getCurrentUser } from '../lib/session';
import BranchPicker from '../components/BranchPicker';
import MiniBarChart from '../components/MiniBarChart';

function localDateValue() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function summarizeFollowUps(tasks) {
  const today = localDateValue();
  const open = tasks.filter((task) => task.status === 'open');
  return {
    open: open.length,
    overdue: open.filter((task) => task.dueAt && String(task.dueAt).slice(0, 10) < today).length,
    dueToday: open.filter((task) => task.dueAt && String(task.dueAt).slice(0, 10) === today).length,
  };
}

function mapTodayServices(registers, memberCount) {
  return registers.map((register) => {
    const present = (register.attendance || []).filter((row) => row.status === 'present').length;
    return {
      id: register._id,
      serviceName: register.serviceName,
      serviceTime: register.serviceTime,
      status: register.status,
      present,
      unmarked: register.status === 'finalized' ? 0 : Math.max(0, memberCount - present),
    };
  }).sort((a, b) => a.serviceTime.localeCompare(b.serviceTime));
}

export default function Overview() {
  const user = getCurrentUser();
  const [branchId, setBranchId] = useState('');
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [followUpSummary, setFollowUpSummary] = useState({ open: 0, overdue: 0, dueToday: 0 });
  const [followUpError, setFollowUpError] = useState('');
  const [syncSummary, setSyncSummary] = useState({ pending: 0, failed: 0 });
  const [todayServices, setTodayServices] = useState([]);
  const [todayServiceError, setTodayServiceError] = useState('');
  const isAdmin = ['national_admin', 'territory_admin', 'branch_admin'].includes(user?.role);

  useEffect(() => {
    initBranch();
  }, []);

  useEffect(() => {
    if (branchId) refresh();
  }, [branchId]);

  useEffect(() => {
    let active = true;
    let removeRegisterListener = () => {};
    if (branchId) {
      const serviceDate = localDateValue();
      let registerSnapshot = [];
      let registersLoaded = false;
      let memberCount;
      let refreshedRegistersReceived = false;
      const updateCachedServices = () => {
        if (active && registersLoaded && memberCount !== undefined) {
          setTodayServices(mapTodayServices(registerSnapshot, memberCount));
        }
      };
      const handleRegistersRefreshed = (event) => {
        if (event.detail.branchId !== branchId || event.detail.serviceDate !== serviceDate) return;
        refreshedRegistersReceived = true;
        registerSnapshot = event.detail.registers;
        registersLoaded = true;
        updateCachedServices();
      };
      window.addEventListener('dominion:attendance-day-refreshed', handleRegistersRefreshed);
      removeRegisterListener = () => {
        window.removeEventListener('dominion:attendance-day-refreshed', handleRegistersRefreshed);
      };
      Promise.all([
        loadAttendanceRegistersForDay(branchId, serviceDate).then((registers) => {
          if (!refreshedRegistersReceived) registerSnapshot = registers;
          registersLoaded = true;
          updateCachedServices();
          return registers;
        }),
        loadMembers({
          branchId,
          onCached: (cachedMembers) => {
            if (cachedMembers.length) memberCount = cachedMembers.length;
            updateCachedServices();
          },
        }),
      ])
        .then(([registers, members]) => {
          if (!active) return;
          if (!refreshedRegistersReceived) registerSnapshot = registers;
          memberCount = members.length;
          setTodayServices(mapTodayServices(registerSnapshot, memberCount));
          setTodayServiceError('');
        })
        .catch((error) => {
          if (active) setTodayServiceError(error.message || 'Could not load today’s attendance registers.');
        });
    } else {
      setTodayServices([]);
    }
    loadCallCenterQueue({
      branchId: branchId || undefined,
      onCached: ({ tasks }) => {
        if (!active) return;
        setFollowUpSummary(summarizeFollowUps(tasks));
      },
    })
      .then(({ tasks }) => {
        if (!active) return;
        setFollowUpSummary(summarizeFollowUps(tasks));
        setFollowUpError('');
      })
      .catch((error) => {
        if (active) setFollowUpError(error.message || 'Could not load follow-up summary.');
      });
    getOutboxStatus()
      .then((status) => {
        if (active) setSyncSummary(status);
      })
      .catch(() => {
        if (active) setSyncSummary(null);
      });
    return () => {
      active = false;
      removeRegisterListener();
    };
  }, [branchId]);

  async function initBranch() {
    // Default to the signed-in staff member's own branch if they have
    // exactly one; otherwise let them pick (national/territory admins
    // scoped to several).
    if (user?.branches?.length === 1) {
      setBranchId(user.branches[0]);
      return;
    }
    const db = await getDB();
    const allBranches = await db.getAll('branches');
    const branches = user?.role === 'national_admin'
      ? allBranches
      : allBranches.filter((branch) => user?.branches?.map(String).includes(String(branch._id)));
    if (branches.length > 0) setBranchId(branches[0]._id);
    setLoading(false);
  }

  async function refresh() {
    setLoading(true);
    const s = await loadBranchOverview(branchId, { onCached: (cached) => {
      setStats(cached);
      setLoading(false);
    } });
    if (s) setStats(s);
    setLoading(false);
  }

  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 20 }}>
        <div>
          <h1>Overview</h1>
          <p style={{ color: 'var(--ink-500)', marginTop: 6 }}>
            {stats ? stats.branchName : 'Select a branch'}
          </p>
        </div>
        <div style={{ width: 220 }}>
          <BranchPicker value={branchId} onChange={setBranchId} />
        </div>
      </div>

      {!navigator.onLine && (
        <p style={{ color: 'var(--warn-text)', fontSize: 13, marginBottom: 16 }}>
          This dashboard needs a connection to compute — check back once you're back online.
        </p>
      )}

      <section aria-label="Your next actions" className="responsive-grid-2" style={{ marginBottom: 20 }}>
        <div className="card overview-action-card overview-service-card">
          <span className="overview-action-kicker">ATTENDANCE</span>
          <strong>{todayServiceError ? 'Today’s service status unavailable' : todayServices.length ? `${todayServices.length} service${todayServices.length === 1 ? '' : 's'} today` : 'No service register for today yet'}</strong>
          {todayServiceError ? (
            <span>{todayServiceError}</span>
          ) : todayServices.length ? (
            <div className="overview-service-list">
              {todayServices.map((service) => {
                const params = new URLSearchParams({
                  branchId,
                  serviceName: service.serviceName,
                  serviceDate: localDateValue(),
                  serviceTime: service.serviceTime,
                });
                return (
                  <Link key={service.id} to={`/checkin?${params.toString()}`} className="overview-service-entry">
                    <strong>{service.serviceName}</strong>
                    <span>{service.serviceTime} · {service.present} present{service.status === 'finalized' ? ' · finalized' : ` · ${service.unmarked} unmarked`}</span>
                  </Link>
                );
              })}
            </div>
          ) : <span>Create a service for today or continue a register already in progress.</span>}
          <Link
            to={`/checkin?branchId=${encodeURIComponent(branchId || '')}`}
            className="overview-action-link"
          >Go to attendance →</Link>
        </div>
        <Link to="/call-center" className="card overview-action-card">
          <span className="overview-action-kicker">CALL CENTRE</span>
          <strong>{followUpError ? 'Open the follow-up queue' : `${followUpSummary.overdue + followUpSummary.dueToday} priority follow-ups`}</strong>
          <span>{followUpError || `${followUpSummary.overdue} overdue · ${followUpSummary.dueToday} due today · ${followUpSummary.open} open total`}</span>
          <span className="overview-action-link">Review next actions →</span>
        </Link>
        <Link to="/members" className="card overview-action-card">
          <span className="overview-action-kicker">PEOPLE</span>
          <strong>Find a member or visitor</strong>
          <span>Open a person’s attendance and contact history or create a new record.</span>
          <span className="overview-action-link">Search people →</span>
        </Link>
        {isAdmin && (
          <Link to="/branches" className="card overview-action-card">
            <span className="overview-action-kicker">ADMINISTRATION</span>
            <strong>Review branch activity</strong>
            <span>Check branch operations and switch to another authorized branch.</span>
            <span className="overview-action-link">View branches →</span>
          </Link>
        )}
        {syncSummary && (syncSummary.pending > 0 || syncSummary.failed > 0) && (
          <div className="card overview-action-card overview-sync-card" role="status">
            <span className="overview-action-kicker">DEVICE SYNC</span>
            <strong>{syncSummary.failed ? `${syncSummary.failed} change${syncSummary.failed === 1 ? '' : 's'} need attention` : `${syncSummary.pending} change${syncSummary.pending === 1 ? '' : 's'} waiting to sync`}</strong>
            <span>{syncSummary.failed ? 'Use the sync controls at the top of the app to retry.' : 'Saved on this device; sync will resume when you are online.'}</span>
          </div>
        )}
      </section>

      {loading && navigator.onLine && <p style={{ color: 'var(--ink-500)' }}>Loading…</p>}

      {!loading && navigator.onLine && !stats && branchId && (
        <p style={{ color: 'var(--ink-500)' }}>No data yet for this branch.</p>
      )}

      {stats && (
        <>
          <div className="responsive-grid-2" style={{ marginBottom: 20 }}>
            <div className="card">
              <p style={{ fontSize: 13, color: 'var(--ink-500)' }}>First-time visitors this month</p>
              <p style={{ fontFamily: 'var(--font-serif)', fontSize: 32, color: 'var(--navy-900)', margin: '6px 0' }}>
                {stats.firstTimeVisitors}
              </p>
            </div>
            <div className="card">
              <p style={{ fontSize: 13, color: 'var(--ink-500)' }}>New members this month</p>
              <p style={{ fontFamily: 'var(--font-serif)', fontSize: 32, color: 'var(--navy-900)', margin: '6px 0' }}>
                {stats.newMembersThisMonth}
              </p>
            </div>
          </div>

          <div className="card" style={{ marginBottom: 20 }}>
            <h2 style={{ marginBottom: 14 }}>Attendance, last 8 weeks</h2>
            {stats.attendance.length > 0 ? (
              <MiniBarChart
                data={stats.attendance}
                labelKey="week"
                valueKey="count"
                height={120}
                formatLabel={(v) => new Date(v).toLocaleDateString('default', { month: 'numeric', day: 'numeric' })}
              />
            ) : (
              <p style={{ color: 'var(--ink-500)', fontSize: 14 }}>No check-ins recorded yet for this branch.</p>
            )}
          </div>

          <div className="responsive-grid-2">
            <div className="card">
              <h2>Needs follow-up</h2>
              <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
                {stats.needsFollowUp.length === 0 && (
                  <p style={{ color: 'var(--ink-500)', fontSize: 14 }}>No one flagged right now.</p>
                )}
                {stats.needsFollowUp.map((m) => (
                  <Link
                    key={m.id}
                    to={`/members/${m.id}`}
                    style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, textDecoration: 'none', color: 'inherit' }}
                  >
                    <span>{m.name}</span>
                    <span className="badge warn">
                      {m.weeksAbsent === null ? 'never checked in' : `${m.weeksAbsent} wks absent`}
                    </span>
                  </Link>
                ))}
              </div>
            </div>

            <div className="card">
              <h2>Upcoming events</h2>
              <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
                {stats.upcomingEvents.length === 0 && (
                  <p style={{ color: 'var(--ink-500)', fontSize: 14 }}>Nothing scheduled yet.</p>
                )}
                {stats.upcomingEvents.map((e) => (
                  <Link key={e.id} to={`/events/${e.id}`} style={{ display: 'block', textDecoration: 'none', color: 'inherit' }}>
                    <p style={{ fontSize: 14 }}>{e.title}</p>
                    <p style={{ fontSize: 12, color: 'var(--ink-500)', marginTop: 2 }}>
                      {new Date(e.startsAt).toLocaleString('default', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                      {e.location && ` · ${e.location}`}
                    </p>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
