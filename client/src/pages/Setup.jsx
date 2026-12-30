import PasswordInput from '../components/PasswordInput';
import { useEffect, useState } from 'react';
import { activateSession } from '../lib/db';

const inputStyle = {
  width: '100%',
  padding: '9px 12px',
  border: '1px solid var(--line)',
  borderRadius: 8,
  fontSize: 14,
  marginBottom: 14,
};

export default function Setup() {
  const [checking, setChecking] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(null);
  const [form, setForm] = useState({
    churchName: '',
    branchName: '',
    branchAddress: '',
    country: '',
    region: '',
    timeZone: 'Africa/Freetown',
    name: '',
    email: '',
    password: '',
  });
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function checkSetup() {
    setChecking(true);
    setError('');
    try {
      const res = await fetch('/api/bootstrap');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not check setup status.');
      setNeedsBootstrap(data.needsBootstrap);
      if (!data.needsBootstrap) window.location.href = '/login';
    } catch {
      setNeedsBootstrap(null);
      setError('Could not check setup status. Check your connection and try again.');
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    checkSetup();
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await fetch('/api/bootstrap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Something went wrong.');
        return;
      }
      await activateSession(data.token);
      localStorage.setItem('token', data.token);
      window.location.href = '/';
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  }

  if (checking) {
    return (
      <div style={{ minHeight: 'calc(100vh - var(--app-attribution-height, 36px))', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--navy-900)' }}>
        <p style={{ color: '#cfe0f2' }}>Checking setup status…</p>
      </div>
    );
  }

  if (needsBootstrap === false) return null; // redirecting to /login

  if (needsBootstrap === null) {
    return (
      <div style={{ minHeight: 'calc(100vh - var(--app-attribution-height, 36px))', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--navy-900)' }}>
        <div className="card" style={{ width: 400, background: 'var(--white)' }}>
          <p role="alert" style={{ color: 'var(--warn-text)', fontSize: 13, marginBottom: 14 }}>{error}</p>
          <button type="button" className="btn btn-primary" style={{ width: '100%' }} onClick={checkSetup} disabled={checking}>
            {checking ? 'Checking…' : 'Retry'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: 'calc(100vh - var(--app-attribution-height, 36px))', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, background: 'var(--navy-900)' }}>
      <form onSubmit={handleSubmit} className="card" style={{ width: 720, maxWidth: '100%', background: 'var(--white)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
          <span style={{ width: 28, height: 28, borderRadius: 8, border: '1.5px solid var(--navy-900)' }} />
          <span style={{ fontFamily: 'var(--font-serif)', fontSize: 18, color: 'var(--navy-900)' }}>Welcome</span>
        </div>

        <p style={{ fontSize: 14, color: 'var(--ink-700)', marginBottom: 18 }}>
          Create the church and its first branch identity, then the national administrator account. This setup can only be completed once.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>Church name</label>
            <input
              style={inputStyle}
              value={form.churchName}
              onChange={(e) => setForm({ ...form, churchName: e.target.value })}
              maxLength={120}
              placeholder="e.g. Dominion City Church"
              required
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>First branch name</label>
            <input
              style={inputStyle}
              value={form.branchName}
              onChange={(e) => setForm({ ...form, branchName: e.target.value })}
              maxLength={120}
              placeholder="Name of the first branch"
              required
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>Branch address</label>
            <input
              style={inputStyle}
              value={form.branchAddress}
              onChange={(e) => setForm({ ...form, branchAddress: e.target.value })}
              maxLength={240}
              placeholder="Street, area, or location"
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>Country</label>
            <input
              style={inputStyle}
              value={form.country}
              onChange={(e) => setForm({ ...form, country: e.target.value })}
              maxLength={120}
              placeholder="Country"
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>Region / state</label>
            <input
              style={inputStyle}
              value={form.region}
              onChange={(e) => setForm({ ...form, region: e.target.value })}
              maxLength={120}
              placeholder="Region or state"
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>Time zone</label>
            <input
              style={inputStyle}
              value={form.timeZone}
              onChange={(e) => setForm({ ...form, timeZone: e.target.value })}
              maxLength={120}
              placeholder="Africa/Freetown"
              required
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>National admin name</label>
            <input
              style={inputStyle}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              maxLength={120}
              autoComplete="name"
              required
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>Admin email</label>
            <input
              style={inputStyle}
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              maxLength={254}
              autoComplete="email"
              required
            />
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>Password</label>
            <PasswordInput
              style={inputStyle}
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              placeholder="At least 8 characters"
              minLength={8}
              maxLength={72}
              autoComplete="new-password"
              required
            />
          </div>
        </div>

        {error && <p role="alert" style={{ color: 'var(--warn-text)', fontSize: 13, marginBottom: 12 }}>{error}</p>}

        <button
          type="submit"
          className="btn btn-primary"
          style={{ width: '100%' }}
          disabled={
            submitting ||
            !form.churchName.trim() ||
            !form.branchName.trim() ||
            !form.name.trim() ||
            !form.email.trim() ||
            form.password.length < 8 ||
            new TextEncoder().encode(form.password).length > 72
          }
        >
          {submitting ? 'Setting up…' : 'Create admin account'}
        </button>
      </form>
    </div>
  );
}
