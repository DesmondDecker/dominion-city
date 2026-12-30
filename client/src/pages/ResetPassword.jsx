import { useState } from 'react';
import PasswordInput from '../components/PasswordInput';

export default function ResetPassword() {
  const [form, setForm] = useState({ email: '', code: '', password: '' });
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const field = (name) => ({ value: form[name], required: true, onChange: (e) => setForm({ ...form, [name]: e.target.value }), style: { display: 'block', width: '100%', padding: 10, margin: '4px 0 12px' } });

  async function submit(event) {
    event.preventDefault();
    try {
      const res = await fetch('/api/password-reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
      const data = await res.json();
      setDone(res.ok);
      setMessage(res.ok ? 'Password changed. You can sign in now.' : data.error);
    } catch {
      setMessage('Could not reach the server. Check your connection.');
    }
  }

  return (
    <form onSubmit={submit} className="card" style={{ maxWidth: 360, margin: '48px auto' }}>
      <h1>Reset password</h1>
      <p>Ask your admin for a reset code.</p>
      {!done && (
        <>
          <label>Email<input type="email" autoComplete="username" {...field('email')} /></label>
          <label>Reset code<input autoComplete="one-time-code" {...field('code')} /></label>
          <label>New password<PasswordInput autoComplete="new-password" minLength={8} {...field('password')} /></label>
          <button type="submit" className="btn btn-primary">Change password</button>
        </>
      )}
      {message && <p role="status">{message}</p>}
      <a href="/login">Back to sign in</a>
    </form>
  );
}
