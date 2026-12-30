import PasswordInput from '../components/PasswordInput';
import { useEffect, useState } from 'react';
import { activateSession } from '../lib/db';
import { useSearchParams } from 'react-router-dom';

const inputStyle = {
  width: '100%',
  padding: '9px 12px',
  border: '1px solid var(--line)',
  borderRadius: 8,
  fontSize: 14,
  marginBottom: 16,
};

export default function AcceptInvite() {
  const [searchParams] = useSearchParams();
  const linkedCode = (searchParams.get('code') || searchParams.get('token') || '').trim();
  const [code, setCode] = useState(linkedCode);
  const [invite, setInvite] = useState(null);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (linkedCode) verifyCode(linkedCode);
  }, [linkedCode]);

  async function verifyCode(nextCode) {
    const normalized = nextCode.trim().toUpperCase();
    if (!normalized) {
      setError('Enter your invite code.');
      return;
    }
    setError('');
    setInvite(null);
    try {
      const queryParam = searchParams.get('token') && !searchParams.get('code') ? 'token' : 'code';
      const res = await fetch(`/api/accept-invite?${queryParam}=${encodeURIComponent(normalized)}`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'This invite code is invalid or has expired.');
        return;
      }
      setInvite(data);
    } catch {
      setError('Could not reach the server. Check your connection.');
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (new TextEncoder().encode(password).length > 72) {
      setError('Password must be 72 UTF-8 bytes or fewer.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch('/api/accept-invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code.trim().toUpperCase(), password }),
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

  return (
    <div style={{ minHeight: 'calc(100vh - var(--app-attribution-height, 36px))', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--navy-900)' }}>
      <div className="card" style={{ width: 380, background: 'var(--white)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
          <span style={{ width: 28, height: 28, borderRadius: 8, border: '1.5px solid var(--navy-900)' }} />
          <span style={{ fontFamily: 'var(--font-serif)', fontSize: 18, color: 'var(--navy-900)' }}>Dominion City</span>
        </div>

        {!invite && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              verifyCode(code);
            }}
          >
            <p style={{ fontSize: 14, marginBottom: 16 }}>Enter the invite code given to you by an administrator.</p>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>Invite code</label>
            <input
              style={{ ...inputStyle, textTransform: 'uppercase', letterSpacing: '0.14em', fontWeight: 600 }}
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
              placeholder="8-character code"
              minLength={8}
              maxLength={8}
              autoComplete="off"
              autoFocus
            />
            <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={code.length !== 8}>
              Continue
            </button>
          </form>
        )}

        {error && <p role="alert" style={{ color: 'var(--warn-text)', fontSize: 14, marginTop: 12 }}>{error}</p>}

        {invite && (
          <form onSubmit={handleSubmit}>
            <p style={{ fontSize: 14, marginBottom: 16 }}>
              Welcome, <strong>{invite.name}</strong> — set a password to join as{' '}
              <strong>{invite.role.replace('_', ' ')}</strong>.
            </p>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>Password</label>
            <PasswordInput
              style={inputStyle}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              minLength={8}
              maxLength={72}
              autoComplete="new-password"
            />
            <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
              {submitting ? 'Setting up…' : 'Set password & sign in'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
