import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { loadVisitorIntake, submitVisitorRegistration } from '../lib/visitorRegistrations';

const inputStyle = {
  width: '100%',
  padding: '10px 12px',
  border: '1px solid var(--line)',
  borderRadius: 8,
  fontSize: 15,
};

function makeSubmissionId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function VisitorIntake() {
  const { branchId } = useParams();
  const [branchInfo, setBranchInfo] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    phone: '',
    email: '',
    contactPreference: 'whatsapp',
    consentToContact: false,
    website: '',
  });
  const [submissionId, setSubmissionId] = useState(makeSubmissionId);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    let active = true;
    loadVisitorIntake(branchId)
      .then((result) => {
        if (active) setBranchInfo(result);
      })
      .catch((error) => {
        if (active) setLoadError(error.message);
      });
    return () => {
      active = false;
    };
  }, [branchId]);

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitting(true);
    setSubmitError('');
    try {
      const result = await submitVisitorRegistration(branchId, {
        ...form,
        submissionId,
      });
      setSuccess(result.message);
      setForm({
        firstName: '',
        lastName: '',
        phone: '',
        email: '',
        contactPreference: 'whatsapp',
        consentToContact: false,
        website: '',
      });
      setSubmissionId(makeSubmissionId());
    } catch (error) {
      setSubmitError(error.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main style={{ minHeight: 'calc(100vh - 36px)', padding: '32px 16px', background: 'var(--app-bg, #f2f6fc)' }}>
      <section className="card" style={{ maxWidth: 560, margin: '0 auto', padding: 'clamp(20px, 5vw, 36px)' }}>
        <p style={{ color: 'var(--blue-600)', fontSize: 12, fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase' }}>
          Dominion City
        </p>
        <h1 style={{ margin: '8px 0' }}>Welcome</h1>
        {branchInfo ? (
          <p style={{ color: 'var(--ink-500)', marginBottom: 22 }}>
            Register your visit at <strong>{branchInfo.branch.name}</strong>
            {branchInfo.church.name ? ` · ${branchInfo.church.name}` : ''}
          </p>
        ) : loadError ? (
          <p role="alert" style={{ color: 'var(--red-700, #a32626)' }}>{loadError}</p>
        ) : (
          <p role="status" style={{ color: 'var(--ink-500)' }}>Loading branch details…</p>
        )}

        {success ? (
          <div role="status" style={{ padding: 16, borderRadius: 10, background: '#e8f6ee', color: '#155d35' }}>
            <h2 style={{ marginTop: 0 }}>Thank you for visiting</h2>
            <p>{success}</p>
          </div>
        ) : branchInfo && (
          <form onSubmit={handleSubmit}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
              <Field label="First name">
                <input
                  autoComplete="given-name"
                  maxLength={120}
                  required
                  style={inputStyle}
                  value={form.firstName}
                  onChange={(event) => setForm({ ...form, firstName: event.target.value })}
                />
              </Field>
              <Field label="Last name">
                <input
                  autoComplete="family-name"
                  maxLength={120}
                  required
                  style={inputStyle}
                  value={form.lastName}
                  onChange={(event) => setForm({ ...form, lastName: event.target.value })}
                />
              </Field>
            </div>
            <Field label="Phone number">
              <input
                autoComplete="tel"
                maxLength={80}
                required={form.contactPreference !== 'email'}
                style={inputStyle}
                type="tel"
                value={form.phone}
                onChange={(event) => setForm({ ...form, phone: event.target.value })}
              />
            </Field>
            <Field label="Email (optional unless you prefer email)">
              <input
                autoComplete="email"
                maxLength={254}
                required={form.contactPreference === 'email'}
                style={inputStyle}
                type="email"
                value={form.email}
                onChange={(event) => setForm({ ...form, email: event.target.value })}
              />
            </Field>
            <Field label="Preferred follow-up">
              <select
                style={inputStyle}
                value={form.contactPreference}
                onChange={(event) => setForm({ ...form, contactPreference: event.target.value })}
              >
                <option value="whatsapp">WhatsApp</option>
                <option value="phone">Phone call</option>
                <option value="email">Email</option>
              </select>
            </Field>
            <label style={{ display: 'block', margin: '14px 0', lineHeight: 1.5 }}>
              <input
                type="checkbox"
                required
                checked={form.consentToContact}
                onChange={(event) => setForm({ ...form, consentToContact: event.target.checked })}
                style={{ marginRight: 9 }}
              />
              I agree that Dominion City may contact me about my visit using my selected method.
            </label>
            <label
              aria-hidden="true"
              style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}
            >
              Website
              <input
                tabIndex={-1}
                autoComplete="off"
                value={form.website}
                onChange={(event) => setForm({ ...form, website: event.target.value })}
              />
            </label>
            <p style={{ color: 'var(--ink-500)', fontSize: 13, lineHeight: 1.5 }}>
              Your details go to this branch for review and won’t become a member record unless approved.
              No automated messages are sent by this form.
            </p>
            {submitError && <p role="alert" style={{ color: 'var(--red-700, #a32626)' }}>{submitError}</p>}
            <button type="submit" className="btn btn-primary" disabled={submitting} style={{ width: '100%', marginTop: 12 }}>
              {submitting ? 'Sending…' : 'Send visitor card'}
            </button>
          </form>
        )}
      </section>
    </main>
  );
}

function Field({ label, children }) {
  return (
    <label style={{ display: 'block', marginBottom: 13 }}>
      <span style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>{label}</span>
      {children}
    </label>
  );
}
