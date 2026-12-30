import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import BranchPicker from '../components/BranchPicker';
import { loadBranches } from '../lib/branches';
import { loadDepartments } from '../lib/departments';
import { logContact } from '../lib/evangelismContacts';
import { loadMembers } from '../lib/members';
import { loadCallCenterQueue, recordCallInteraction, reopenCallTask, scheduleMemberFollowUp } from '../lib/callCenter';
import { getCurrentUser } from '../lib/session';
import '../styles/call-center.css';

const OUTCOMES = [
  ['no_answer', 'No answer'],
  ['reached', 'Reached'],
  ['voicemail', 'Left voicemail'],
  ['follow_up', 'Call again'],
  ['resolved', 'Resolved'],
  ['wrong_number', 'Wrong number'],
];

const OUTREACH_OUTCOMES = [
  ['interested', 'Interested'],
  ['accepted_christ', 'Accepted Christ'],
  ['already_member', 'Already a member'],
  ['not_interested', 'Not interested'],
  ['other', 'Other'],
];
const PAGE_SIZE_OPTIONS = [10, 25, 50];

function localDateValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function displayDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function dateOnlyValue(value) {
  if (!value) return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : localDateValue(date);
}

function displayDueDate(value) {
  const date = dateOnlyValue(value);
  if (!date) return 'Not scheduled';
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function isOverdue(task) {
  const dueDate = dateOnlyValue(task.dueAt);
  return task.status === 'open' && dueDate && dueDate < localDateValue();
}

export default function CallCenter() {
  const user = getCurrentUser();
  const [searchParams, setSearchParams] = useSearchParams();
  const [branchId, setBranchId] = useState(user?.branches?.length === 1 ? user.branches[0] : '');
  const [branches, setBranches] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [activeFilter, setActiveFilter] = useState(() => {
    const filter = searchParams.get('filter');
    return ['open', 'completed'].includes(filter) ? filter : 'open';
  });
  const [query, setQuery] = useState(() => searchParams.get('query') || '');
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE_OPTIONS[0]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [queueError, setQueueError] = useState('');
  const [syncWarning, setSyncWarning] = useState('');
  const [notice, setNotice] = useState('');
  const [callTask, setCallTask] = useState(null);
  const [showOutreachForm, setShowOutreachForm] = useState(false);
  const [showScheduleForm, setShowScheduleForm] = useState(false);
  const [scheduleMembers, setScheduleMembers] = useState([]);
  const [loadingScheduleMembers, setLoadingScheduleMembers] = useState(false);
  const [scheduleMembersError, setScheduleMembersError] = useState('');
  const refreshSequence = useRef(0);

  useEffect(() => {
    let active = true;
    Promise.all([loadBranches(), loadDepartments()])
      .then(([branchList, departmentList]) => {
        if (!active) return;
        setBranches(branchList);
        setDepartments(departmentList);
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || 'Could not load call center setup.');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    refresh();
  }, [branchId]);

  async function refresh() {
    const sequence = refreshSequence.current + 1;
    refreshSequence.current = sequence;
    setLoading(true);
    setQueueError('');
    try {
      const data = await loadCallCenterQueue({
        branchId,
        onCached: (cached) => {
          if (sequence !== refreshSequence.current) return;
          setTasks(cached.tasks);
          setLoading(false);
          setSyncWarning(cached.warning || (!navigator.onLine ? 'Offline mode: showing follow-ups saved on this device.' : ''));
        },
      });
      if (sequence !== refreshSequence.current) return;
      setTasks(data.tasks);
      setSyncWarning(data.warning || (!navigator.onLine ? 'Offline mode: showing follow-ups saved on this device.' : ''));
    } catch (loadError) {
      if (sequence !== refreshSequence.current) return;
      setQueueError(loadError.message || 'Could not load the call queue.');
    } finally {
      if (sequence === refreshSequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    setPage(1);
  }, [activeFilter, branchId, pageSize, query]);

  useEffect(() => {
    const queryParam = searchParams.get('query');
    if (queryParam !== null && queryParam !== query) setQuery(queryParam);
    const filterParam = searchParams.get('filter');
    if (['open', 'completed'].includes(filterParam) && filterParam !== activeFilter) setActiveFilter(filterParam);
    const memberId = searchParams.get('memberId');
    if (!memberId) return;
    openScheduleForm(memberId);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('memberId');
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams]);

  const openTasks = useMemo(() => tasks.filter((task) => task.status === 'open'), [tasks]);
  const totals = useMemo(() => ({
    open: openTasks.length,
    members: openTasks.filter((task) => task.sourceType === 'member').length,
    evangelism: openTasks.filter((task) => task.sourceType === 'evangelism_contact').length,
    completed: tasks.filter((task) => task.status === 'completed').length,
    overdue: openTasks.filter(isOverdue).length,
  }), [openTasks, tasks]);

  const visibleTasks = useMemo(() => {
    let result = tasks;
    if (activeFilter === 'open') result = result.filter((task) => task.status === 'open');
    if (activeFilter === 'overdue') result = result.filter((task) => isOverdue(task));
    if (activeFilter === 'members') result = result.filter((task) => task.status === 'open' && task.sourceType === 'member');
    if (activeFilter === 'evangelism') result = result.filter((task) => task.status === 'open' && task.sourceType === 'evangelism_contact');
    if (activeFilter === 'completed') result = result.filter((task) => task.status === 'completed');
    const needle = query.trim().toLowerCase();
    if (needle) {
      result = result.filter((task) =>
        `${task.name} ${task.phone} ${task.reason}`.toLowerCase().includes(needle)
      );
    }
    // Work out each row's urgency once; doing it inside the sort is slow on phones.
    const today = localDateValue();
    const ranks = new Map(result.map((task) => [task, task.status !== 'open' ? 4
      : isOverdue(task) ? 0
      : dateOnlyValue(task.dueAt) === today ? 1
      : task.dueAt ? 2 : 3]));
    return result.slice().sort((a, b) => {
      const priorityDifference = ranks.get(a) - ranks.get(b);
      if (priorityDifference) return priorityDifference;
      if (a.status === 'open' && b.status === 'open' && a.dueAt && b.dueAt) {
        return new Date(a.dueAt) - new Date(b.dueAt);
      }
      return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
    });
  }, [activeFilter, query, tasks]);

  const recentCalls = useMemo(
    () => tasks.flatMap((task) => (task.interactions || []).map((interaction) => ({ task, interaction })))
      .sort((a, b) => new Date(b.interaction.calledAt) - new Date(a.interaction.calledAt))
      .slice(0, 6),
    [tasks]
  );
  const pageCount = Math.max(1, Math.ceil(visibleTasks.length / pageSize));
  const pageTasks = useMemo(
    () => visibleTasks.slice((page - 1) * pageSize, page * pageSize),
    [page, pageSize, visibleTasks]
  );
  const firstVisible = visibleTasks.length ? (page - 1) * pageSize + 1 : 0;
  const lastVisible = Math.min(page * pageSize, visibleTasks.length);

  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  async function handleCallSave(form) {
    try {
      const updated = await recordCallInteraction(callTask, form);
      setTasks((previous) => {
        const found = previous.some((task) => task.sourceKey === updated.sourceKey);
        return found
          ? previous.map((task) => task.sourceKey === updated.sourceKey ? updated : task)
          : [updated, ...previous];
      });
      setCallTask(null);
      setNotice(updated.status === 'completed' ? 'Follow-up marked resolved.' : 'Call activity saved.');
    } catch (saveError) {
      setError(saveError.message || 'Could not save this call.');
    }
  }

  async function handleOutreachSave(form) {
    try {
      const contact = await logContact({
        ...form,
        branchId,
        followUpNeeded: true,
      });
      setShowOutreachForm(false);
      setNotice(`${contact.name} was added to the evangelism follow-up queue.`);
      await refresh();
    } catch (saveError) {
      setError(saveError.message || 'Could not add this outreach contact.');
    }
  }

  async function handleReopen(task) {
    try {
      const updated = await reopenCallTask(task);
      setTasks((previous) => previous.map((item) => item.sourceKey === updated.sourceKey ? updated : item));
      setNotice(`${task.name}'s follow-up was reopened.`);
    } catch (reopenError) {
      setError(reopenError.message || 'Could not reopen this follow-up.');
    }
  }

  async function openScheduleForm(memberId = '') {
    setSelectedMemberId(memberId);
    setShowScheduleForm(true);
    setLoadingScheduleMembers(true);
    setScheduleMembersError('');
    try {
      const members = await loadMembers({ branchId: branchId || undefined });
      const availableMembers = members.filter((member) => !member.deletionRequestedAt);
      setScheduleMembers(availableMembers);
      if (memberId && !availableMembers.some((member) => String(member._id) === String(memberId))) {
        setScheduleMembersError('This person is unavailable in your current branch scope. Select a person from the list instead.');
        setSelectedMemberId('');
      }
    } catch (loadError) {
      setScheduleMembersError(loadError.message || 'Could not load people for follow-up.');
    } finally {
      setLoadingScheduleMembers(false);
    }
  }

  async function handleScheduleSave(form) {
    const member = scheduleMembers.find((item) => String(item._id) === String(form.memberId));
    if (!member) {
      setError('Select a member or visitor to schedule.');
      return;
    }
    try {
      const updated = await scheduleMemberFollowUp(member, form);
      setTasks((previous) => {
        const found = previous.some((task) => task.sourceKey === updated.sourceKey);
        return found
          ? previous.map((task) => task.sourceKey === updated.sourceKey ? updated : task)
          : [updated, ...previous];
      });
      setShowScheduleForm(false);
      setNotice(`Follow-up scheduled for ${member.firstName} ${member.lastName}.`);
    } catch (scheduleError) {
      setError(scheduleError.message || 'Could not schedule this follow-up.');
    }
  }

  const outreachDepartments = departments.filter((department) =>
    department.trackOutreachContacts &&
    (department.scope === 'national' || !branchId || String(department.branch) === String(branchId))
  );

  return (
    <div className="call-center-page">
      <header className="call-center-heading">
        <div>
          <span className="call-center-eyebrow">MEMBER CARE & OUTREACH</span>
          <h1>Call Centre</h1>
          <p>Keep in touch, follow up with visitors, and support people in your community.</p>
        </div>
        <div className="call-center-heading-actions">
          <label className="call-center-branch">
            <span>Branch</span>
            <BranchPicker value={branchId} onChange={setBranchId} />
          </label>
          <button className="btn btn-primary" onClick={() => setShowOutreachForm(true)}>
            <CallCenterIcon name="userPlus" />
            Add outreach contact
          </button>
          <button className="btn btn-secondary" onClick={openScheduleForm}>
            <CallCenterIcon name="calendarCheck" />
            Schedule member follow-up
          </button>
        </div>
      </header>

      <section className="call-center-stats" aria-label="Call center summary">
        {loading ? (
          Array.from({ length: 4 }, (_, index) => <StatSkeleton key={index} />)
        ) : (
          <>
            <StatCard icon="phone" label="Open follow-ups" value={totals.open} note="Across this queue" tone="blue" selected={activeFilter === 'open'} onClick={() => setActiveFilter('open')} />
            <StatCard icon="heart" label="Member check-ins" value={totals.members} note="Visitors and at-risk members" tone="green" selected={activeFilter === 'members'} onClick={() => setActiveFilter('members')} />
            <StatCard icon="users" label="Evangelism contacts" value={totals.evangelism} note="People reached in outreach" tone="purple" selected={activeFilter === 'evangelism'} onClick={() => setActiveFilter('evangelism')} />
            <StatCard icon="clock" label="Overdue" value={totals.overdue} note="Past their scheduled date" tone="amber" selected={activeFilter === 'overdue'} onClick={() => setActiveFilter('overdue')} />
          </>
        )}
      </section>

      {error && <div className="call-center-alert error" role="alert">{error}</div>}
      {syncWarning && <div className="call-center-alert warning" role="status">{syncWarning}</div>}
      {notice && <div className="call-center-alert success" role="status">{notice}</div>}

      <section className="call-center-content card">
        <div className="call-center-list-heading">
          <div>
            <h2>Follow-up queue</h2>
            <p>Prioritize upcoming calls and record each outcome.</p>
          </div>
          <button className="btn btn-secondary" onClick={refresh} disabled={loading}>
            <CallCenterIcon name="refresh" />
            Refresh
          </button>
        </div>

        <div className="call-center-toolbar">
          <div className="call-center-tabs" role="tablist" aria-label="Filter follow-ups">
            {[
              ['open', 'Open', totals.open],
              ['overdue', 'Overdue', totals.overdue],
              ['members', 'Member care', totals.members],
              ['evangelism', 'Evangelism', totals.evangelism],
              ['completed', 'Resolved', totals.completed],
            ].map(([filter, label, count]) => (
              <button
                type="button"
                key={filter}
                role="tab"
                aria-selected={activeFilter === filter}
                className={activeFilter === filter ? 'active' : ''}
                onClick={() => setActiveFilter(filter)}
              >
                {label}<span>{count}</span>
              </button>
            ))}
          </div>
          <label className="call-center-search">
            <CallCenterIcon name="search" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search name, phone, or reason"
              aria-label="Search call follow-ups"
            />
            {query && (
              <button type="button" className="call-center-clear-search" onClick={() => setQuery('')} aria-label="Clear search">×</button>
            )}
          </label>
        </div>

        <div className="call-center-table-wrap">
          <table className="call-center-table">
            <thead>
              <tr>
                <th>Person</th>
                <th>Follow-up reason</th>
                <th>Last contact</th>
                <th>Next follow-up</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            {!loading && !queueError && visibleTasks.length > 0 && (
            <tbody>
              {pageTasks.map((task) => {
                const lastInteraction = task.interactions?.[task.interactions.length - 1];
                const overdue = isOverdue(task);
                return (
                  <tr key={task.sourceKey}>
                    <td>
                      <div className="call-center-person">
                        <span className={`call-center-avatar ${task.sourceType === 'evangelism_contact' ? 'outreach' : ''}`}>
                          {task.name?.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?'}
                        </span>
                        <span className="call-center-person-copy">
                          {task.sourceType === 'member' ? (
                            <Link to={`/members/${task.sourceId}`}>{task.name}</Link>
                          ) : (
                            <strong>{task.name}</strong>
                          )}
                          <span>{task.phone || 'No phone number'}{task.location ? ` · ${task.location}` : ''}{task.branch && branches.find((branch) => String(branch._id) === String(task.branch))?.name ? ` · ${branches.find((branch) => String(branch._id) === String(task.branch)).name}` : ''}</span>
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className={`call-center-source ${task.sourceType}`}>{task.reason}</span>
                      {task.outreachOutcome && <small className="call-center-outreach-outcome">{task.outreachOutcome.replaceAll('_', ' ')}</small>}
                    </td>
                    <td>
                      {lastInteraction ? (
                        <span className="call-center-date">{displayDate(lastInteraction.calledAt)} · {lastInteraction.outcome.replaceAll('_', ' ')}</span>
                      ) : <span className="call-center-muted">Not contacted yet</span>}
                    </td>
                    <td>
                      <span className={`call-center-date${overdue ? ' overdue' : ''}`}>
                        {overdue && <CallCenterIcon name="alert" />}
                        {displayDueDate(task.dueAt)}
                      </span>
                    </td>
                    <td><span className={`call-center-state ${task.status}${overdue ? ' overdue' : ''}`}>{task.status === 'completed' ? 'Resolved' : overdue ? 'Overdue' : 'Open'}</span></td>
                    <td className="call-center-row-actions">
                      {task.phone && <a className="call-center-icon-button" href={`tel:${task.phone}`} aria-label={`Call ${task.name}`} title="Call this person"><CallCenterIcon name="phone" /></a>}
                      {task.status === 'open' && (
                        <button className="btn btn-primary call-center-log-button" onClick={() => setCallTask(task)}>
                          Log call
                        </button>
                      )}
                      {task.status === 'completed' && (
                        <button className="btn btn-secondary call-center-log-button" onClick={() => handleReopen(task)}>
                          Reopen
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            )}
          </table>
          {loading && <TableSkeleton />}
          {!loading && queueError && (
            <div className="call-center-empty-state" role="status">
              <span className="call-center-empty-icon"><CallCenterIcon name="alert" /></span>
              <h3>We couldn’t load the call queue</h3>
              <p>{queueError} Your saved follow-up data hasn’t been changed.</p>
              <button className="btn btn-secondary" onClick={refresh}>
                <CallCenterIcon name="refresh" />
                Try again
              </button>
            </div>
          )}
          {!loading && !queueError && visibleTasks.length === 0 && (
            <EmptyQueue
              hasQueue={tasks.length > 0}
              hasSearch={Boolean(query.trim())}
              filter={activeFilter}
              onClearSearch={() => setQuery('')}
              onAddOutreach={() => setShowOutreachForm(true)}
            />
          )}
        </div>
        <footer className="call-center-list-footer">
          <span>
            {loading ? 'Loading follow-ups…' : visibleTasks.length ? `Showing ${firstVisible}–${lastVisible} of ${visibleTasks.length} follow-ups` : 'Showing 0 follow-ups'}
          </span>
          <div className="call-center-pagination">
            <label>
              <span>Rows</span>
              <select aria-label="Rows per page" value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
                {PAGE_SIZE_OPTIONS.map((size) => <option value={size} key={size}>{size}</option>)}
              </select>
            </label>
            <nav aria-label="Follow-up pages">
              <button type="button" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={loading || page <= 1} aria-label="Previous page">
                <CallCenterIcon name="chevronLeft" />
              </button>
              <span>Page <strong>{page}</strong> of <strong>{pageCount}</strong></span>
              <button type="button" onClick={() => setPage((current) => Math.min(pageCount, current + 1))} disabled={loading || page >= pageCount} aria-label="Next page">
                <CallCenterIcon name="chevronRight" />
              </button>
            </nav>
          </div>
        </footer>
      </section>

      <section className="call-center-recent card">
        <div className="call-center-list-heading">
          <div>
            <h2>Recent activity</h2>
            <p>Latest call outcomes recorded by your team.</p>
          </div>
        </div>
        {loading ? (
          <RecentActivitySkeleton />
        ) : queueError ? (
          <p className="call-center-muted call-center-no-activity">Recent activity is unavailable until the queue can be loaded.</p>
        ) : recentCalls.length === 0 ? (
          <p className="call-center-muted call-center-no-activity">No calls have been logged yet.</p>
        ) : (
          <div className="call-center-activity-list">
            {recentCalls.map(({ task, interaction }) => (
              <div className="call-center-activity" key={interaction.clientEventId}>
                <span className={`call-center-activity-icon ${interaction.outcome === 'resolved' ? 'resolved' : ''}`}>
                  <CallCenterIcon name={interaction.outcome === 'resolved' ? 'check' : 'phone'} />
                </span>
                <div>
                  <p><strong>{task.name}</strong> · {interaction.outcome.replaceAll('_', ' ')}</p>
                  {interaction.notes && <span>{interaction.notes}</span>}
                </div>
                <time>{displayDate(interaction.calledAt)}</time>
              </div>
            ))}
          </div>
        )}
      </section>

      {callTask && (
        <CallLogModal task={callTask} onCancel={() => setCallTask(null)} onSubmit={handleCallSave} />
      )}
      {showOutreachForm && (
        <OutreachContactModal
          branchId={branchId}
          departments={outreachDepartments}
          onCancel={() => setShowOutreachForm(false)}
          onSubmit={handleOutreachSave}
        />
      )}
      {showScheduleForm && (
        <ScheduleFollowUpModal
          members={scheduleMembers}
          selectedMemberId={selectedMemberId}
          loading={loadingScheduleMembers}
          loadError={scheduleMembersError}
          onRetry={openScheduleForm}
          onCancel={() => setShowScheduleForm(false)}
          onSubmit={handleScheduleSave}
        />
      )}
    </div>
  );
}

function StatCard({ icon, label, value, note, tone, selected, onClick }) {
  return (
    <button className={`call-center-stat card${selected ? ' selected' : ''}`} onClick={onClick} type="button" aria-pressed={selected} aria-label={`Show ${label.toLowerCase()}: ${value}`}>
      <div className="call-center-stat-top">
        <span className={`call-center-stat-icon ${tone}`}><CallCenterIcon name={icon} /></span>
        <span>{label}</span>
      </div>
      <strong>{value}</strong>
      <small>{note}</small>
    </button>
  );
}

function StatSkeleton() {
  return (
    <div className="call-center-stat-skeleton card" aria-hidden="true">
      <span className="skeleton-line short" />
      <span className="skeleton-line value" />
      <span className="skeleton-line medium" />
    </div>
  );
}

function TableSkeleton() {
  return (
    <div className="call-center-skeleton-table" role="status" aria-label="Loading follow-ups">
      {Array.from({ length: 6 }, (_, index) => (
        <div className="call-center-skeleton-row" key={index} aria-hidden="true">
          <span className="skeleton-line person" />
          <span className="skeleton-line reason" />
          <span className="skeleton-line date" />
          <span className="skeleton-line date" />
          <span className="skeleton-line status" />
          <span className="skeleton-line action" />
        </div>
      ))}
    </div>
  );
}

function RecentActivitySkeleton() {
  return (
    <div className="call-center-activity-skeleton" role="status" aria-label="Loading recent activity">
      {Array.from({ length: 4 }, (_, index) => (
        <div className="call-center-activity-skeleton-row" key={index} aria-hidden="true">
          <span className="skeleton-line icon" />
          <span className="skeleton-line text" />
          <span className="skeleton-line date" />
        </div>
      ))}
    </div>
  );
}

function EmptyQueue({ hasQueue, hasSearch, filter, onClearSearch, onAddOutreach }) {
  const title = hasSearch
    ? 'No matches found'
    : filter === 'completed'
      ? 'No resolved follow-ups yet'
      : filter === 'overdue'
        ? 'No overdue follow-ups'
      : filter === 'members'
        ? 'No member follow-ups'
        : filter === 'evangelism'
          ? 'No evangelism follow-ups'
          : hasQueue
            ? 'You’re all caught up'
            : 'Your follow-up queue is clear';
  const description = hasSearch
    ? 'Try another name, phone number, or follow-up reason.'
    : filter === 'completed'
      ? 'Resolved calls will appear here so your team can review past care.'
      : filter === 'overdue'
        ? 'You’re up to date. Follow-ups past their scheduled date will be highlighted here.'
      : filter === 'members'
        ? 'Visitors and members who need a pastoral check-in will appear here.'
        : filter === 'evangelism'
          ? 'Contacts marked for follow-up by an outreach team will appear here.'
          : 'New visitors, members needing care, and outreach contacts will appear here.';

  return (
    <div className="call-center-empty-state">
      <span className="call-center-empty-icon"><CallCenterIcon name={hasSearch ? 'search' : 'check'} /></span>
      <h3>{title}</h3>
      <p>{description}</p>
      {hasSearch ? (
        <button className="btn btn-secondary" onClick={onClearSearch}>Clear search</button>
      ) : filter === 'open' || filter === 'evangelism' ? (
        <button className="btn btn-primary" onClick={onAddOutreach}>
          <CallCenterIcon name="userPlus" />
          Add outreach contact
        </button>
      ) : null}
    </div>
  );
}

function CallLogModal({ task, onCancel, onSubmit }) {
  const [form, setForm] = useState({ outcome: 'reached', notes: '', nextFollowUpAt: '' });
  const [saving, setSaving] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setSaving(true);
    await onSubmit(form);
    setSaving(false);
  }

  return (
    <div className="call-center-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onCancel();
    }}>
      <form className="call-center-modal card" onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="call-log-title">
        <div className="call-center-modal-heading">
          <div>
            <span className="call-center-eyebrow">CALL ACTIVITY</span>
            <h2 id="call-log-title">Log call with {task.name}</h2>
            <p>{task.phone || 'No phone number saved'}</p>
          </div>
          <button type="button" className="call-center-modal-close" onClick={onCancel} aria-label="Close">×</button>
        </div>
        <label className="call-center-form-field">
          <span>Call outcome</span>
          <select value={form.outcome} onChange={(event) => setForm({ ...form, outcome: event.target.value })}>
            {OUTCOMES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {form.outcome !== 'resolved' && (
          <label className="call-center-form-field">
            <span>Next follow-up date <small>{form.outcome === 'follow_up' ? 'Required for call again' : 'Optional'}</small></span>
            <input
              type="date"
              min={localDateValue()}
              required={form.outcome === 'follow_up'}
              value={form.nextFollowUpAt}
              onChange={(event) => setForm({ ...form, nextFollowUpAt: event.target.value })}
            />
          </label>
        )}
        <label className="call-center-form-field">
          <span>Notes <small>Do not include sensitive personal information.</small></span>
          <textarea maxLength={2000} rows={4} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Brief summary of the conversation" />
        </label>
        <div className="call-center-modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save call record'}</button>
        </div>
      </form>
    </div>
  );
}

function OutreachContactModal({ branchId, departments, onCancel, onSubmit }) {
  const [form, setForm] = useState({
    departmentId: departments[0]?._id || '',
    name: '',
    phone: '',
    location: '',
    outcome: 'interested',
    followUpDate: localDateValue(),
    notes: '',
  });
  const [saving, setSaving] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setSaving(true);
    await onSubmit(form);
    setSaving(false);
  }

  return (
    <div className="call-center-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onCancel();
    }}>
      <form className="call-center-modal card" onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="outreach-title">
        <div className="call-center-modal-heading">
          <div>
            <span className="call-center-eyebrow">EVANGELISM</span>
            <h2 id="outreach-title">Add outreach contact</h2>
            <p>Save a person reached and add them to the follow-up queue.</p>
          </div>
          <button type="button" className="call-center-modal-close" onClick={onCancel} aria-label="Close">×</button>
        </div>
        {departments.length === 0 ? (
          <div className="call-center-no-department">
            No outreach-enabled department is available for this branch. Enable outreach contact tracking in a department first.
            <Link to="/departments">Go to departments</Link>
          </div>
        ) : (
          <>
            <label className="call-center-form-field">
              <span>Evangelism department</span>
              <select value={form.departmentId} required onChange={(event) => setForm({ ...form, departmentId: event.target.value })}>
                {departments.map((department) => <option key={department._id} value={department._id}>{department.name}</option>)}
              </select>
            </label>
            <div className="call-center-form-grid">
              <label className="call-center-form-field">
                <span>Name</span>
                <input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
              </label>
              <label className="call-center-form-field">
                <span>Phone number</span>
                <input type="tel" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} />
              </label>
              <label className="call-center-form-field">
                <span>Area / location</span>
                <input value={form.location} onChange={(event) => setForm({ ...form, location: event.target.value })} />
              </label>
              <label className="call-center-form-field">
                <span>Outreach outcome</span>
                <select value={form.outcome} onChange={(event) => setForm({ ...form, outcome: event.target.value })}>
                  {OUTREACH_OUTCOMES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="call-center-form-field">
                <span>Follow-up date</span>
                <input type="date" min={localDateValue()} value={form.followUpDate} onChange={(event) => setForm({ ...form, followUpDate: event.target.value })} />
              </label>
              {branchId && <input type="hidden" value={branchId} readOnly />}
            </div>
            <label className="call-center-form-field">
              <span>Notes</span>
              <textarea rows={3} maxLength={2000} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Brief outreach context" />
            </label>
          </>
        )}
        <div className="call-center-modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
          {departments.length > 0 && <button type="submit" className="btn btn-primary" disabled={saving || !form.name.trim()}>{saving ? 'Saving…' : 'Save contact'}</button>}
        </div>
      </form>
    </div>
  );
}

function ScheduleFollowUpModal({ members, selectedMemberId, loading, loadError, onRetry, onCancel, onSubmit }) {
  const [form, setForm] = useState({ memberId: selectedMemberId || '', reason: 'Pastoral check-in', dueAt: localDateValue() });
  const [saving, setSaving] = useState(false);
  const availableMembers = members.filter((member) => !member.pendingSync && !String(member._id).startsWith('local-'));

  async function submit(event) {
    event.preventDefault();
    setSaving(true);
    await onSubmit(form);
    setSaving(false);
  }

  return (
    <div className="call-center-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onCancel();
    }}>
      <form className="call-center-modal card" onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="schedule-follow-up-title">
        <div className="call-center-modal-heading">
          <div>
            <span className="call-center-eyebrow">MEMBER CARE</span>
            <h2 id="schedule-follow-up-title">Schedule a follow-up</h2>
            <p>Choose a member or visitor and set a reason and due date.</p>
          </div>
          <button type="button" className="call-center-modal-close" onClick={onCancel} aria-label="Close">×</button>
        </div>
        {loading ? (
          <p className="call-center-muted">Loading members and visitors…</p>
        ) : loadError ? (
          <div className="call-center-no-department" role="alert">
            {loadError}
            <button type="button" className="btn btn-secondary" onClick={onRetry}>Try again</button>
          </div>
        ) : availableMembers.length === 0 ? (
          <div className="call-center-no-department">No synced members or visitors are available for this branch yet.</div>
        ) : (
          <>
            <label className="call-center-form-field">
              <span>Member or visitor</span>
              <select required value={form.memberId} onChange={(event) => setForm({ ...form, memberId: event.target.value })}>
                <option value="">Select a person</option>
                {availableMembers.map((member) => (
                  <option key={member._id} value={member._id}>
                    {member.firstName} {member.lastName} · {member.status === 'visitor' ? 'Visitor' : 'Member'}
                  </option>
                ))}
              </select>
            </label>
            <label className="call-center-form-field">
              <span>Follow-up reason</span>
              <input required maxLength={200} value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} placeholder="e.g. Welcome call, pastoral check-in" />
            </label>
            <label className="call-center-form-field">
              <span>Follow-up date</span>
              <input type="date" min={localDateValue()} value={form.dueAt} onChange={(event) => setForm({ ...form, dueAt: event.target.value })} />
            </label>
          </>
        )}
        <div className="call-center-modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
          {!loading && !loadError && availableMembers.length > 0 && (
            <button type="submit" className="btn btn-primary" disabled={saving || !form.memberId || !form.reason.trim()}>
              {saving ? 'Scheduling…' : 'Schedule follow-up'}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

function CallCenterIcon({ name }) {
  const paths = {
    phone: <><path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 11.2 19a19.4 19.4 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7l.5 2.8a2 2 0 0 1-.6 1.8L7.1 10a16 16 0 0 0 6 6l1.7-1.9a2 2 0 0 1 1.9-.5l2.8.5a2 2 0 0 1 1.5 1.8Z" /></>,
    heart: <><path d="M20.8 8.6c0 5.2-8.8 11-8.8 11s-8.8-5.8-8.8-11A4.6 4.6 0 0 1 12 6a4.6 4.6 0 0 1 8.8 2.6Z" /><path d="M8 12h2l1-2 2 4 1-2h2" /></>,
    users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 11h18" /></>,
    calendarCheck: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /><path d="m8 16 2.5 2.5L16 13" /></>,
    userPlus: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20v-1.5A5.5 5.5 0 0 1 8 13h2a5.5 5.5 0 0 1 5.5 5.5V20" /><circle cx="18" cy="7" r="2.5" /><path d="M18 4.5v5M15.5 7h5" /></>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.6 9a7 7 0 0 1 11.6-2L20 12M4 12l2.8 5a7 7 0 0 0 11.6-2" /></>,
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" /></>,
    alert: <><path d="M10.3 3.9 1.8 18.5A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.5L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4m0 4h.01" /></>,
    check: <><path d="m5 12 4 4L19 6" /></>,
    chevronLeft: <><path d="m15 18-6-6 6-6" /></>,
    chevronRight: <><path d="m9 18 6-6-6-6" /></>,
  };
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}
