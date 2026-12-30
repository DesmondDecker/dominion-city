import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { loadMembers, createMember, importMembers } from '../lib/members';
import { memberCsvTemplate, parseMemberCsv } from '../lib/parseMemberCsv';
import { getDB } from '../lib/db';
import BranchPicker from '../components/BranchPicker';

const STATUS_BADGE = { member: 'good', 'at-risk': 'warn', visitor: 'new' };

const inputStyle = {
  width: '100%',
  padding: '8px 10px',
  border: '1px solid var(--line)',
  borderRadius: 8,
  fontSize: 14,
};

export default function Members() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [members, setMembers] = useState([]);
  const [branchNames, setBranchNames] = useState({});
  const [q, setQ] = useState(() => searchParams.get('q') || '');
  const [status, setStatus] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importBranch, setImportBranch] = useState('');
  const [importRows, setImportRows] = useState([]);
  const [importErrors, setImportErrors] = useState([]);
  const [importWarnings, setImportWarnings] = useState([]);
  const [importSkipped, setImportSkipped] = useState([]);
  const [importNotice, setImportNotice] = useState('');
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    const query = searchParams.get('q') || '';
    setQ(query);
    refresh(query);
    loadBranchNames();
  }, [status, searchParams]);

  async function loadBranchNames() {
    // A global directory needs to show WHICH branch each result belongs
    // to — otherwise "search everyone" is indistinguishable from
    // "search my branch" in the UI, even though the server already
    // scopes it correctly for national/territory admins.
    const db = await getDB();
    const branches = await db.getAll('branches');
    setBranchNames(Object.fromEntries(branches.map((b) => [b._id, b.name])));
  }

  async function refresh(query = q) {
    const results = await loadMembers({
      q: query,
      status: status || undefined,
      onCached: setMembers,
    });
    setMembers(results);
  }

  async function handleSearchSubmit(e) {
    e.preventDefault();
    const query = q.trim();
    setSearchParams(query ? { q: query } : {});
  }

  async function handleCreate(form) {
    await createMember(form);
    setShowForm(false);
    refresh();
  }

  async function handleImportFileSelected(event) {
    const file = event.target.files?.[0];
    setImportRows([]);
    setImportErrors([]);
    setImportWarnings([]);
    setImportSkipped([]);
    setImportNotice('');
    if (!file) return;
    const extension = file.name.toLowerCase().split('.').pop();
    if (!['csv', 'xlsx'].includes(extension)) {
      setImportErrors(['Choose a .csv or .xlsx file.']);
      return;
    }
    const isExcel = extension === 'xlsx';
    const maxSize = isExcel ? 5 * 1024 * 1024 : 1024 * 1024;
    if (file.size > maxSize) {
      setImportErrors([`File must be ${isExcel ? '5 MB' : '1 MB'} or smaller.`]);
      return;
    }
    try {
      const parsed = isExcel
        ? await (await import('../lib/parseMemberExcel')).parseMemberExcel(file)
        : parseMemberCsv(await file.text());
      setImportRows(parsed.rows);
      setImportErrors(parsed.errors);
      setImportWarnings(parsed.warnings || []);
      if (parsed.rows.length > 500) {
        setImportErrors((errors) => [...errors, 'CSV imports are limited to 500 rows at a time.']);
      }
    } catch (error) {
      setImportErrors([error.message || 'Could not read this CSV file.']);
    }
  }

  async function handleImport() {
    if (!importBranch) {
      setImportErrors(['Select the branch that these members belong to.']);
      return;
    }
    if (!importRows.length || importErrors.length || importRows.length > 500) return;
    setImporting(true);
    setImportNotice('');
    try {
      const result = await importMembers(importBranch, importRows);
      const skipped = result.skipped || [];
      setImportSkipped(skipped);
      setImportNotice(
        `Imported ${result.created} member${result.created === 1 ? '' : 's'}; skipped ${skipped.length} duplicate${skipped.length === 1 ? '' : 's'}.`
      );
      setImportRows([]);
      setImportErrors([]);
      await refresh();
      const importedIds = new Set((result.members || []).map((member) => String(member._id)));
      const visibleImported = (result.members || []).filter((member) =>
        (!status || member.status === status) &&
        (!q.trim() || `${member.firstName} ${member.lastName}`.toLowerCase().includes(q.trim().toLowerCase()) ||
          String(member.phone || '').includes(q.trim()))
      );
      setMembers((current) => [
        ...visibleImported,
        ...current.filter((member) => !importedIds.has(String(member._id))),
      ]);
    } catch (error) {
      setImportErrors([error.message || 'Could not import members.']);
    } finally {
      setImporting(false);
    }
  }

  function downloadCsvTemplate() {
    const url = URL.createObjectURL(new Blob([memberCsvTemplate()], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'members-template.csv';
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24 }}>
        <div>
          <h1>Members</h1>
          <p style={{ color: 'var(--ink-500)', marginTop: 6 }}>{members.length} shown</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-secondary" onClick={() => setShowImport((open) => !open)}>
            Import file
          </button>
          <button className="btn btn-primary" onClick={() => setShowForm(true)}>
            Add member
          </button>
        </div>
      </div>

      {showImport && (
        <section className="card" style={{ marginBottom: 16 }}>
          <h2 style={{ marginBottom: 8 }}>Import members from CSV or Excel</h2>
          <p style={{ color: 'var(--ink-500)', marginBottom: 12 }}>
            Choose a branch and upload up to 500 rows. Use firstName and lastName, or a full NAME (split at the first space). Optional columns: phone, email, status, dateOfBirth (CSV: YYYY-MM-DD; Excel: YYYY-MM-DD or D/M/YYYY), address, occupation. Excel headers PHONE NUMBER and PROFESSION are also supported.
            Upload a .csv or .xlsx file (the first worksheet is used). Matching email or phone records are skipped; new rows default to member.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 12, marginBottom: 12 }}>
            <label>
              <span style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>Branch</span>
              <BranchPicker value={importBranch} onChange={setImportBranch} />
            </label>
            <label>
              <span style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>CSV or Excel file</span>
              <input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={handleImportFileSelected} />
            </label>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary" onClick={downloadCsvTemplate}>Download CSV template</button>
            <button type="button" className="btn btn-primary" onClick={handleImport} disabled={importing || !importRows.length || importErrors.length > 0}>
              {importing ? 'Importing…' : `Import ${importRows.length} rows`}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setShowImport(false)}>Close</button>
          </div>
          {importNotice && <p role="status" style={{ marginTop: 12 }}>{importNotice}</p>}
          {importSkipped.length > 0 && (
            <ul style={{ color: 'var(--ink-500)', marginTop: 8 }}>
              {importSkipped.slice(0, 10).map((item) => <li key={`${item.row}:${item.reason}`}>Row {item.row}: {item.reason}</li>)}
            </ul>
          )}
          {importWarnings.length > 0 && (
            <ul role="status" style={{ color: 'var(--ink-500)', marginTop: 8 }}>
              {importWarnings.slice(0, 10).map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          )}
          {importErrors.length > 0 && (
            <ul role="alert" style={{ color: 'var(--warn-text)', marginTop: 12 }}>
              {importErrors.slice(0, 10).map((error) => <li key={error}>{error}</li>)}
            </ul>
          )}
        </section>
      )}

      <form onSubmit={handleSearchSubmit} style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        <input
          style={{ ...inputStyle, maxWidth: 320 }}
          placeholder="Search by name or phone…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select style={{ ...inputStyle, maxWidth: 160 }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          <option value="visitor">Visitor</option>
          <option value="member">Member</option>
          <option value="at-risk">At-risk</option>
        </select>
        <button className="btn btn-secondary" type="submit">
          Search
        </button>
      </form>

      {showForm && <NewMemberForm onCancel={() => setShowForm(false)} onSubmit={handleCreate} />}

      <div className="card table-scroll" style={{ padding: 0 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr style={{ textAlign: 'left', color: 'var(--ink-500)', fontSize: 12 }}>
              <th style={{ padding: '14px 20px', fontWeight: 400 }}>Name</th>
              <th style={{ padding: '14px 20px', fontWeight: 400 }}>Branch</th>
              <th style={{ padding: '14px 20px', fontWeight: 400 }}>Phone</th>
              <th style={{ padding: '14px 20px', fontWeight: 400 }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {members.length === 0 && (
              <tr>
                <td colSpan={4} style={{ padding: '20px', color: 'var(--ink-500)' }}>
                  No members found.
                </td>
              </tr>
            )}
            {members.map((m) => (
              <tr key={m._id} style={{ borderTop: '1px solid var(--line)' }}>
                <td style={{ padding: '14px 20px' }}>
                  <Link to={`/members/${m._id}`} style={{ color: 'var(--navy-900)', textDecoration: 'none' }}>
                    {m.firstName} {m.lastName}
                  </Link>
                  {m.pendingSync && (
                    <span className="badge new" style={{ marginLeft: 8 }}>
                      syncing…
                    </span>
                  )}
                </td>
                <td style={{ padding: '14px 20px', color: 'var(--ink-500)' }}>{branchNames[m.branch] || '—'}</td>
                <td style={{ padding: '14px 20px' }}>{m.phone || '—'}</td>
                <td style={{ padding: '14px 20px' }}>
                  <span className={`badge ${STATUS_BADGE[m.status] || 'new'}`}>{m.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function NewMemberForm({ onCancel, onSubmit }) {
  const [form, setForm] = useState({
    firstName: '', lastName: '', phone: '', email: '', dateOfBirth: '', address: '', occupation: '',
    status: 'visitor', branch: '',
  });

  return (
    <form
      className="card"
      style={{ marginBottom: 16 }}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({
          ...form,
          firstName: form.firstName.trim(),
          lastName: form.lastName.trim(),
          phone: form.phone.trim(),
          email: form.email.trim(),
          dateOfBirth: form.dateOfBirth,
          address: form.address.trim(),
          occupation: form.occupation.trim(),
        });
      }}
    >
      <h2 style={{ marginBottom: 14 }}>Add member</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 12, marginBottom: 12 }}>
        <Field label="First name">
          <input style={inputStyle} value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
        </Field>
        <Field label="Last name">
          <input style={inputStyle} value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
        </Field>
        <Field label="Phone">
          <input style={inputStyle} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        </Field>
        <Field label="Email">
          <input style={inputStyle} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </Field>
        <Field label="Date of birth">
          <input style={inputStyle} type="date" value={form.dateOfBirth} onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })} />
        </Field>
        <Field label="Address">
          <input style={inputStyle} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
        </Field>
        <Field label="Occupation">
          <input style={inputStyle} value={form.occupation} onChange={(e) => setForm({ ...form, occupation: e.target.value })} />
        </Field>
        <Field label="Branch">
          <BranchPicker value={form.branch} onChange={(branch) => setForm({ ...form, branch })} />
        </Field>
        <Field label="Status">
          <select style={inputStyle} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
            <option value="visitor">Visitor</option>
            <option value="member">Member</option>
          </select>
        </Field>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="submit" className="btn btn-primary" disabled={!form.firstName.trim() || !form.lastName.trim() || !form.branch}>
          Add member
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Field({ label, children }) {
  return (
    <label style={{ display: 'block' }}>
      <span style={{ display: 'block', fontSize: 13, color: 'var(--ink-500)', marginBottom: 6 }}>{label}</span>
      {children}
    </label>
  );
}
