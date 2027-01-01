import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useOnlineStatus } from '../lib/useOnlineStatus';
import { getCurrentUser } from '../lib/session';
import { clearLocalSession, getOutboxStatus, retryFailedOutbox, syncOutbox } from '../lib/db';
import { loadCallCenterQueue } from '../lib/callCenter';
import { loadMembers } from '../lib/members';
import { pageLoaders, preloadRoutePage } from '../pages/pageLoaders';
import SaveToast from './SaveToast';
import SyncIssues from './SyncIssues';
import InstallButton from './InstallButton';

const ADMIN_ROLES = ['national_admin', 'territory_admin', 'branch_admin'];

const NAV = [
  { to: '/', label: 'Overview', icon: 'overview', end: true },
  { to: '/territories', label: 'Territories', icon: 'territories', adminOnly: true },
  { to: '/branches', label: 'Branches', icon: 'branches' },
  { to: '/members', label: 'Members', icon: 'members' },
  { to: '/call-center', label: 'Call Centre', icon: 'phone' },
  { to: '/visitors', label: 'Visitors', icon: 'members', visitorAdminOnly: true },
  { to: '/checkin', label: 'Attendance', icon: 'attendance' },
  { to: '/events', label: 'Events', icon: 'events' },
  { to: '/departments', label: 'Departments', icon: 'departments' },
  { to: '/welfare', label: 'Welfare', icon: 'welfare' },
  { to: '/admin', label: 'Admin', icon: 'admin', adminOnly: true },
];

const PAGE_TITLES = {
  '/': 'Overview',
  '/territories': 'Territories',
  '/branches': 'Branches & fellowships',
  '/members': 'Members',
  '/call-center': 'Call Centre',
  '/visitors': 'Visitor registrations',
  '/checkin': 'Attendance',
  '/events': 'Events',
  '/departments': 'Departments',
  '/welfare': 'Welfare',
  '/giving': 'Giving',
  '/pastoral-care': 'Pastoral care',
  '/admin': 'Administration',
};

const ROUTE_PREFETCH_URLS = {
  '/': ['/api/call-center', '/api/members'],
  '/territories': ['/api/territories'],
  '/branches': ['/api/branches', '/api/territories'],
  '/members': ['/api/members', '/api/branches'],
  '/call-center': ['/api/call-center', '/api/members', '/api/branches', '/api/departments'],
  '/visitors': ['/api/visitor-registrations?status=pending', '/api/branches'],
  '/checkin': ['/api/members', '/api/branches', '/api/departments'],
  '/events': ['/api/events'],
  '/departments': ['/api/departments', '/api/members'],
  '/welfare': ['/api/welfare-cases', '/api/members'],
  '/admin': ['/api/admin-stats', '/api/staff-invites'],
};

const prefetchedRoutes = new Set();
const prefetchingRoutes = new Map();

function prefetchRoute(pathname, scopeKey) {
  preloadRoutePage(pathname)?.catch((error) => {
    console.warn('Could not preload the requested page.', error);
  });
  const urls = ROUTE_PREFETCH_URLS[pathname];
  const key = `${scopeKey}:${pathname}`;
  if (!urls || !navigator.onLine || prefetchedRoutes.has(key)) return;
  if (prefetchingRoutes.has(key)) return prefetchingRoutes.get(key);
  const token = localStorage.getItem('token') || '';
  const request = Promise.all(urls.map((url) =>
    fetch(url, { headers: { Authorization: `Bearer ${token}` } }).then((response) => {
      if (!response.ok) throw new Error(`Prefetch failed (${response.status})`);
    })
  ))
    .then(() => prefetchedRoutes.add(key))
    .catch(() => {})
    .finally(() => prefetchingRoutes.delete(key));
  prefetchingRoutes.set(key, request);
  return request;
}

export default function Layout() {
  const online = useOnlineStatus();
  const user = getCurrentUser();
  const userScopeKey = `${user?.userId || ''}:${user?.role || ''}:${(user?.branches || []).map(String).sort().join(',')}`;
  const location = useLocation();
  const navigate = useNavigate();
  const [globalSearch, setGlobalSearch] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeSearchResult, setActiveSearchResult] = useState(0);
  const [outboxStatus, setOutboxStatus] = useState({ pending: 0, failed: 0 });
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState('');
  const isAttendancePage = location.pathname.startsWith('/checkin');
  const activePage = Object.keys(PAGE_TITLES)
    .sort((a, b) => b.length - a.length)
    .find((path) => path === '/' ? location.pathname === '/' : location.pathname.startsWith(path));
  const pageTitle = PAGE_TITLES[activePage] || 'Church management';
  const isAdmin = ['national_admin', 'branch_admin'].includes(user?.role);
  const visibleNav = NAV.filter((item) =>
    (!item.adminOnly || isAdmin) &&
    (!item.visitorAdminOnly || ['national_admin', 'branch_admin'].includes(user?.role))
  );
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    if (!online) return undefined;
    const warm = () => prefetchRoute(location.pathname, userScopeKey);
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(warm, { timeout: 800 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(warm, 100);
    return () => window.clearTimeout(timer);
  }, [location.pathname, online, userScopeKey]);

  useEffect(() => {
    let active = true;
    async function refreshOutboxStatus() {
      try {
        const status = await getOutboxStatus();
        if (active) setOutboxStatus(status);
      } catch (error) {
        if (active) setSyncError(error.message || 'Could not read local sync status.');
      }
    }
    refreshOutboxStatus();
    const timer = window.setInterval(refreshOutboxStatus, 8_000);
    window.addEventListener('online', refreshOutboxStatus);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('online', refreshOutboxStatus);
    };
  }, []);

  useEffect(() => {
    const needle = globalSearch.trim();
    if (needle.length < 2) {
      setSearchResults([]);
      setSearchError('');
      setSearchLoading(false);
      return undefined;
    }
    let active = true;
    const timer = window.setTimeout(async () => {
      setSearchLoading(true);
      setSearchError('');
      try {
        const [members, queue] = await Promise.all([
          loadMembers({ q: needle }),
          loadCallCenterQueue(),
        ]);
        if (!active) return;
        const allowedBranches = user?.role === 'national_admin' ? null : new Set((user?.branches || []).map(String));
        const scopedMembers = members.filter((member) => allowedBranches === null || allowedBranches.has(String(member.branch)));
        const memberResults = scopedMembers.slice(0, 5).map((member) => ({
          key: `member:${member._id}`,
          label: `${member.firstName} ${member.lastName}`.trim(),
          detail: `${member.status === 'visitor' ? 'Visitor' : 'Member'}${member.phone ? ` · ${member.phone}` : ''}`,
          to: `/members/${encodeURIComponent(member._id)}`,
        }));
        const contactResults = queue.tasks
          .filter((task) => task.sourceType === 'evangelism_contact' &&
            (allowedBranches === null || (task.branch && allowedBranches.has(String(task.branch)))) &&
            `${task.name} ${task.phone} ${task.reason}`.toLowerCase().includes(needle.toLowerCase()))
          .slice(0, 4)
          .map((task) => ({
            key: task.sourceKey,
            label: task.name,
            detail: `Outreach contact${task.phone ? ` · ${task.phone}` : ''}`,
            to: `/call-center?query=${encodeURIComponent(task.name)}&filter=${task.status === 'completed' ? 'completed' : 'open'}`,
          }));
        setSearchResults([...memberResults, ...contactResults].slice(0, 8));
        setActiveSearchResult(0);
      } catch (error) {
        if (active) setSearchError(error.message || 'Could not search people.');
      } finally {
        if (active) setSearchLoading(false);
      }
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [globalSearch, userScopeKey]);

  // Fetch page code in the background so moving between pages doesn't pause.
  useEffect(() => {
    if (navigator.connection?.saveData) return undefined;
    const timer = window.setTimeout(() => {
      Object.values(pageLoaders).forEach((load) => load().catch(() => {}));
      // Have the call queue ready before anyone opens it.
      const branches = getCurrentUser()?.branches;
      loadCallCenterQueue({ branchId: branches?.length === 1 ? branches[0] : '' }).catch(() => {});
    }, 2500);
    return () => window.clearTimeout(timer);
  }, []);

  async function handleSync(retryFailed = false) {
    if (!online || syncing) return;
    setSyncing(true);
    setSyncError('');
    try {
      const status = retryFailed ? await retryFailedOutbox() : (await syncOutbox(), await getOutboxStatus());
      setOutboxStatus(status);
      if (status.pending || status.failed) {
        setSyncError(`${status.pending} pending and ${status.failed} failed. Review failed records and retry after correcting them. If your session expired, sign in again; pending records are kept.`);
      }
    } catch (error) {
      setSyncError(error.message || 'Sync could not be completed.');
    } finally {
      setSyncing(false);
    }
  }

  function chooseSearchResult(result) {
    setGlobalSearch('');
    setSearchOpen(false);
    setSearchResults([]);
    navigate(result.to);
  }

  async function handleLogout() {
    const { pending, failed } = await getOutboxStatus();
    if (pending + failed > 0 && !window.confirm(`${pending + failed} records haven’t synced. They stay on this device and are sent only when you sign in again. Sign out?`)) return;
    await clearLocalSession();
    localStorage.removeItem('token');
    window.location.href = '/login';
  }

  return (
    <div className="app-shell" style={{ display: 'flex' }}>
      {/* Mobile-only header bar — hidden on desktop via CSS */}
      <div className="mobile-header">
        <span style={{ fontFamily: 'var(--font-serif)', fontSize: 16 }}>Dominion City</span>
        <button className="menu-toggle" onClick={() => setDrawerOpen(true)} aria-label="Open menu">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
      </div>

      {drawerOpen && <div className="sidebar-backdrop open" onClick={() => setDrawerOpen(false)} />}

      <aside
        className={`app-sidebar${drawerOpen ? ' open' : ''}`}
        style={{
          width: 240,
          flexShrink: 0,
          background: 'var(--navy-900)',
          color: '#cfe0f2',
          display: 'flex',
          flexDirection: 'column',
          padding: '24px 16px',
        }}
      >
        <div className="sidebar-brand">
          <div className="sidebar-brand-mark" aria-hidden="true">DC</div>
          <div className="sidebar-brand-copy">
            <strong>Dominion City</strong>
            <span>Management system</span>
          </div>
          <button
            className="menu-toggle"
            onClick={() => setDrawerOpen(false)}
            aria-label="Close menu"
            style={{ display: drawerOpen ? 'inline-flex' : 'none' }}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>

        <nav className="sidebar-nav">
          {visibleNav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onPointerEnter={() => prefetchRoute(item.to, userScopeKey)}
              onPointerDown={() => prefetchRoute(item.to, userScopeKey)}
              onFocus={() => prefetchRoute(item.to, userScopeKey)}
              onClick={() => setDrawerOpen(false)}
              style={({ isActive }) => ({
                color: isActive ? '#fff' : '#a9c0d8',
                background: isActive ? 'var(--blue-600)' : 'transparent',
              })}
            >
              <SidebarIcon name={item.icon} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-account">
          <div className={`connection-indicator${online ? ' online' : ' offline'}`} aria-hidden="true" />
          <div className="sidebar-account-copy">
            <strong>{user?.name || user?.email?.split('@')[0] || 'Church staff'}</strong>
            <span>{user?.role?.replaceAll('_', ' ') || 'Staff account'}</span>
          </div>
          <span className="sidebar-connection-label">{online ? 'Online' : 'Offline'}</span>
          <div className="sidebar-install"><InstallButton /></div>
          <button
            type="button"
            className="btn btn-secondary sidebar-signout"
            onClick={handleLogout}
          >
            Sign out
          </button>
        </div>
      </aside>

      <div className="app-workspace">
        <header className="app-topbar">
          <div className="app-topbar-brand">
            <span>DOMINION CITY</span>
            <span className="app-topbar-separator">/</span>
            <strong>{pageTitle}</strong>
          </div>
          <form
            className="app-topbar-search"
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              const query = globalSearch.trim();
              if (searchResults.length && searchResults[activeSearchResult]) {
                chooseSearchResult(searchResults[activeSearchResult]);
              } else if (query) {
                navigate(`/members?q=${encodeURIComponent(query)}`);
                setSearchOpen(false);
              }
            }}
            onKeyDown={(event) => {
              if (!searchOpen || !searchResults.length) return;
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveSearchResult((index) => (index + 1) % searchResults.length);
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveSearchResult((index) => (index - 1 + searchResults.length) % searchResults.length);
              } else if (event.key === 'Escape') {
                setSearchOpen(false);
              }
            }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setSearchOpen(false);
            }}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <circle cx="10.8" cy="10.8" r="6.8" />
              <path d="m16 16 5 5" />
            </svg>
            <input
              aria-label="Search members, visitors, and outreach contacts"
              aria-expanded={searchOpen && globalSearch.trim().length >= 2}
              aria-controls="global-search-results"
              aria-autocomplete="list"
              placeholder="Search members, visitors, or outreach"
              value={globalSearch}
              onFocus={() => setSearchOpen(true)}
              onChange={(event) => {
                setGlobalSearch(event.target.value);
                setSearchOpen(true);
              }}
            />
            <kbd>Enter</kbd>
            {searchOpen && globalSearch.trim().length >= 2 && (
              <div id="global-search-results" className="global-search-results" role="listbox" aria-label="People search results">
                {searchLoading ? <p role="status">Searching…</p> : searchError ? (
                  <p role="alert">{searchError}</p>
                ) : searchResults.length ? searchResults.map((result, index) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={index === activeSearchResult}
                    key={result.key}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => chooseSearchResult(result)}
                  >
                    <strong>{result.label}</strong>
                    <span>{result.detail}</span>
                  </button>
                )) : <p>No matching people found.</p>}
              </div>
            )}
          </form>
          <div className="app-topbar-meta">
            <span className={`topbar-status${online ? ' online' : ' offline'}`}>
              <i aria-hidden="true" />
              {online ? 'Connected' : 'Working offline'}
            </span>
            <time dateTime={new Date().toISOString()}>
              {new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
            </time>
          </div>
        </header>
        {!online && (
          <div
            role="status"
            style={{
              background: 'var(--warn-bg)',
              color: 'var(--warn-text)',
              fontSize: 13,
              padding: '8px 16px',
              borderBottom: '1px solid var(--line)',
            }}
          >
            You're offline. Changes are saved on this device and will sync automatically when you're back online.
          </div>
        )}
        <div className={`sync-status-bar${outboxStatus.failed ? ' has-failures' : outboxStatus.pending ? ' has-pending' : ''}`} role="status">
          <span>
            {syncError
              ? syncError
              : outboxStatus.failed
                ? `${outboxStatus.failed} change${outboxStatus.failed === 1 ? '' : 's'} need attention`
                : outboxStatus.pending
                  ? `${outboxStatus.pending} change${outboxStatus.pending === 1 ? '' : 's'} saved on this device and waiting to sync`
                  : online ? 'All changes synced' : 'Changes will sync when you reconnect'}
          </span>
          {online && (outboxStatus.pending > 0 || outboxStatus.failed > 0) && (
            <div>
              <button type="button" className="sync-status-button" onClick={() => handleSync(false)} disabled={syncing}>
                {syncing ? 'Syncing…' : 'Sync now'}
              </button>
              {outboxStatus.failed > 0 && (
                <button type="button" className="sync-status-button" onClick={() => handleSync(true)} disabled={syncing}>
                  Retry failed
                </button>
              )}
            </div>
          )}
        </div>
        <SyncIssues count={outboxStatus.failed} onChange={() => getOutboxStatus().then(setOutboxStatus)} />
        <SaveToast />
        <main
          className={`app-main${isAttendancePage ? ' attendance-main' : ''}`}
          style={{ flex: 1, padding: '32px', maxWidth: 1480, width: '100%' }}
        >
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function SidebarIcon({ name }) {
  const paths = {
    overview: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    territories: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" /></>,
    branches: <><path d="M4 20V9l8-5 8 5v11M9 20v-6h6v6M2 20h20" /><path d="M12 4v3" /></>,
    members: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
    phone: <><path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 11.2 19a19.4 19.4 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7l.5 2.8a2 2 0 0 1-.6 1.8L7.1 10a16 16 0 0 0 6 6l1.7-1.9a2 2 0 0 1 1.9-.5l2.8.5a2 2 0 0 1 1.5 1.8Z" /></>,
    attendance: <><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M8 2v4m8-4v4M3 9h18m-13 5 2 2 4-4" /></>,
    events: <><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M8 2v4m8-4v4M3 9h18M8 13h3m-3 4h7" /></>,
    departments: <><rect x="3" y="3" width="8" height="8" rx="1" /><rect x="13" y="3" width="8" height="5" rx="1" /><rect x="13" y="10" width="8" height="11" rx="1" /><rect x="3" y="13" width="8" height="8" rx="1" /></>,
    welfare: <><path d="M20.8 8.6c0 5.2-8.8 11-8.8 11s-8.8-5.8-8.8-11A4.6 4.6 0 0 1 12 6a4.6 4.6 0 0 1 8.8 2.6Z" /><path d="M8 12h2l1-2 2 4 1-2h2" /></>,
    giving: <><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7H14a3.5 3.5 0 0 1 0 7H6" /></>,
    care: <><path d="M12 21s-8-4.4-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 6.6-8 11-8 11Z" /><path d="M9 12h6m-3-3v6" /></>,
    admin: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.7 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.7-1l-1.7.7-1.4-2.4 1.4-1.1a7 7 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.7-1l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.7 1l1.7-.7 1.4 2.4-1.4 1.1a7 7 0 0 1-.1 2Z" /></>,
  };

  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {paths[name] || <><circle cx="12" cy="12" r="9" /><path d="M12 8v8M8 12h8" /></>}
    </svg>
  );
}
