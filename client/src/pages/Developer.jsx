import { useEffect, useState } from 'react';

export default function Developer() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  async function load() {
    setError('');
    try {
      const res = await fetch('/api/developer', { cache: 'no-store', headers: { Authorization: `Bearer ${localStorage.getItem('token')}` } });
      if (!res.ok) throw new Error(res.status === 404 ? 'This page is for developers only.' : 'Could not load monitoring.');
      setData(await res.json());
    } catch (loadError) {
      setError(loadError.message);
    }
  }
  useEffect(() => { load(); }, []);

  const table = (title, rows, column, value) => (
    <div className="card" style={{ marginBottom: 16, overflowX: 'auto' }}>
      <h2>{title}</h2>
      {rows.length === 0 ? <p>Nothing recorded in the last 7 days.</p> : (
        <table style={{ width: '100%', textAlign: 'left' }}>
          <thead><tr><th>Where</th><th>What</th><th>Count</th><th>{column}</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={`${r._id.source}|${r._id.name}`}><td>{r._id.source}</td><td>{r._id.name}</td><td>{r.count}</td><td>{value(r)}</td></tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );

  return (
    <div>
      <h1>System monitor</h1>
      <p><button type="button" className="btn btn-secondary" onClick={load}>Refresh</button></p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && (
        <>
          <p>Database responded in {data.databaseMs} ms.</p>
          {table('Server errors', data.errors, 'Last seen', (r) => new Date(r.last).toLocaleString())}
          {table('Slowest screens and requests', data.screens, 'Average ms', (r) => Math.round(r.average))}
        </>
      )}
    </div>
  );
}
