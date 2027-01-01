import { useCallback, useEffect, useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { loadBranches } from '../lib/branches';
import { loadVisitorRegistrations, reviewVisitorRegistration } from '../lib/visitorRegistrations';

const FILTERS = ['pending', 'approved', 'declined'];

export default function Visitors() {
  const [branches, setBranches] = useState([]);
  const [branchId, setBranchId] = useState('');
  const [status, setStatus] = useState('pending');
  const [registrations, setRegistrations] = useState([]);
  const [loadingBranches, setLoadingBranches] = useState(true);
  const [loadingRegistrations, setLoadingRegistrations] = useState(false);
  const [actingId, setActingId] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    loadBranches({ onCached: (items) => active && setBranches(items) })
      .then((items) => {
        if (!active) return;
        const activeBranches = items.filter((branch) => branch.status === 'active');
        setBranches(activeBranches);
        setBranchId((current) => current || String(activeBranches[0]?._id || ''));
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || 'Could not load branches.');
      })
      .finally(() => {
        if (active) setLoadingBranches(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const refreshRegistrations = useCallback(async () => {
    setLoadingRegistrations(true);
    setError('');
    try {
      const items = await loadVisitorRegistrations({ branchId, status });
      setRegistrations(items);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoadingRegistrations(false);
    }
  }, [branchId, status]);

  useEffect(() => {
    refreshRegistrations();
  }, [refreshRegistrations]);

  const selectedBranch = useMemo(
    () => branches.find((branch) => String(branch._id) === String(branchId)),
    [branches, branchId]
  );
  const registrationUrl = selectedBranch
    ? new URL(`/visit/${selectedBranch._id}`, window.location.origin).toString()
    : '';

  async function handleReview(registration, action) {
    setActingId(registration._id);
    setError('');
    try {
      await reviewVisitorRegistration(registration._id, action);
      await refreshRegistrations();
    } catch (reviewError) {
      setError(reviewError.message);
    } finally {
      setActingId('');
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(registrationUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('Could not copy the link. Select and copy the address shown below the QR code.');
    }
  }

  return (
    <div>
      <div style={{ marginBottom: 22 }}>
        <h1>Visitor registrations</h1>
        <p style={{ color: 'var(--ink-500)', marginTop: 6 }}>
          Share a branch QR code, then review each card before adding the person to the visitor follow-up queue.
        </p>
      </div>

      {error && <p role="alert" className="card" style={{ color: 'var(--red-700, #a32626)' }}>{error}</p>}

      <section className="card" style={{ marginBottom: 22 }}>
        <h2 style={{ marginTop: 0 }}>Branch visitor QR</h2>
        {loadingBranches ? (
          <p role="status">Loading branches…</p>
        ) : branches.length === 0 ? (
          <p>No active branches are available for visitor registration.</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1fr) minmax(220px, 280px)', gap: 24, alignItems: 'center' }}>
            <label>
              <span style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>Branch</span>
              <select
                value={branchId}
                onChange={(event) => setBranchId(event.target.value)}
                style={{ width: '100%', padding: '9px 10px', border: '1px solid var(--line)', borderRadius: 8, fontSize: 14 }}
              >
                {branches.map((branch) => (
                  <option key={branch._id} value={branch._id}>{branch.name}</option>
                ))}
              </select>
              <p style={{ color: 'var(--ink-500)', fontSize: 13, marginTop: 10 }}>
                Print this QR or share the link. Visitors can submit a card without an account; administrators must approve it.
              </p>
            </label>
            {registrationUrl && (
              <div style={{ display: 'grid', justifyItems: 'center', gap: 10, padding: 14, border: '1px solid var(--line)', borderRadius: 12 }}>
                <QRCodeSVG value={registrationUrl} size={192} level="M" marginSize={2} />
                <a href={registrationUrl} target="_blank" rel="noreferrer" style={{ maxWidth: '100%', overflowWrap: 'anywhere', fontSize: 12 }}>
                  {registrationUrl}
                </a>
                <button type="button" className="btn btn-secondary" onClick={copyLink}>
                  {copied ? 'Copied' : 'Copy link'}
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      <section>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0 }}>Review queue</h2>
            <p style={{ color: 'var(--ink-500)', fontSize: 13, margin: '5px 0 0' }}>
              Contact details are visible only to authorized church administrators.
            </p>
          </div>
          <select
            aria-label="Registration status"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            style={{ padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, fontSize: 14 }}
          >
            {FILTERS.map((filter) => (
              <option key={filter} value={filter}>{filter[0].toUpperCase() + filter.slice(1)}</option>
            ))}
          </select>
        </div>

        {loadingRegistrations ? (
          <p role="status">Loading registrations…</p>
        ) : registrations.length === 0 ? (
          <div className="card" style={{ color: 'var(--ink-500)' }}>No {status} visitor registrations.</div>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            {registrations.map((registration) => (
              <article key={registration._id} className="card">
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
                  <div>
                    <h3 style={{ margin: '0 0 5px' }}>{registration.firstName} {registration.lastName}</h3>
                    <p style={{ margin: 0, color: 'var(--ink-500)' }}>
                      {registration.branch?.name || 'Branch'} · {new Date(registration.createdAt).toLocaleString()}
                    </p>
                    <p style={{ margin: '10px 0 4px' }}>
                      {registration.phone || registration.email}
                      {registration.phone && registration.email ? ` · ${registration.email}` : ''}
                    </p>
                    <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-500)' }}>
                      Consented to {registration.contactPreference} follow-up
                    </p>
                  </div>
                  {registration.status === 'pending' && (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={!!actingId}
                        onClick={() => handleReview(registration, 'approve')}
                      >
                        {actingId === registration._id ? 'Saving…' : 'Approve'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={!!actingId}
                        onClick={() => handleReview(registration, 'decline')}
                      >
                        Decline
                      </button>
                    </div>
                  )}
                  {registration.status !== 'pending' && (
                    <span className={`badge ${registration.status === 'approved' ? 'good' : 'warn'}`}>
                      {registration.status}
                    </span>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
