import { useEffect, useState } from 'react';

const headers = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('token')}` });

export default function Staff() {
  const [users, setUsers] = useState([]);
  const [message, setMessage] = useState('');

  async function load() {
    const res = await fetch('/api/staff-accounts', { cache: 'no-store', headers: headers() });
    if (res.ok) setUsers(await res.json());
    else setMessage('Only admins can manage staff accounts.');
  }
  useEffect(() => { load().catch(() => setMessage('You need a connection to manage accounts.')); }, []);

  async function act(user, action) {
    if (action === 'deactivate' && !window.confirm(`Deactivate ${user.name}? They are locked out immediately.`)) return;
    try {
      const res = await fetch('/api/staff-accounts', { method: 'PATCH', headers: headers(), body: JSON.stringify({ userId: user._id, action }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setMessage(data.code ? `Reset code for ${user.name}: ${data.code} (valid 1 hour, shown only now)` : `Updated ${user.name}.`);
      await load();
    } catch (error) {
      setMessage(error.message || 'Could not update this account.');
    }
  }

  return (
    <div>
      <h1>Staff accounts</h1>
      {message && <p role="status" className="card">{message}</p>}
      {users.map((user) => (
        <div key={user._id} className="card" style={{ marginBottom: 10 }}>
          <strong>{user.name}</strong>
          <p>{user.email} · {user.role.replace(/_/g, ' ')}{user.active === false ? ' · deactivated' : ''}</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {user.active === false ? (
              <button type="button" className="btn btn-primary" onClick={() => act(user, 'activate')}>Reactivate</button>
            ) : (
              <>
                <button type="button" className="btn btn-secondary" onClick={() => act(user, 'reset-code')}>Password reset code</button>
                <button type="button" className="btn btn-secondary" onClick={() => act(user, 'sign-out')}>Sign out everywhere</button>
                <button type="button" className="btn btn-secondary" onClick={() => act(user, 'deactivate')}>Deactivate</button>
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
