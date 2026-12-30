import { useEffect, useState } from 'react';
import { discardFailedWrite, listFailedWrites } from '../lib/db';

const NAMES = { members: 'Member', checkins: 'Check-in', events: 'Event', branches: 'Branch', departments: 'Department', 'call-center': 'Call record', 'attendance-registers': 'Attendance register' };

function describe({ url, method, body }) {
  const key = url.split('?')[0].replace('/api/', '');
  const who = [body?.firstName, body?.lastName].filter(Boolean).join(' ') || body?.title || body?.name || '';
  const action = method === 'DELETE' ? 'removal' : method === 'PATCH' ? 'update' : 'entry';
  return `${NAMES[key] || key.replace(/-/g, ' ')} ${action}${who ? `: ${who}` : ''}`;
}

export default function SyncIssues({ count, onChange }) {
  const [items, setItems] = useState([]);
  const [confirming, setConfirming] = useState(null);
  useEffect(() => { listFailedWrites().then(setItems).catch(() => {}); }, [count]);
  if (!count || !items.length) return null;

  async function discard(id) {
    if (confirming !== id) return setConfirming(id);
    await discardFailedWrite(id);
    setItems((list) => list.filter((i) => i.id !== id));
    onChange();
  }

  return (
    <details className="sync-issues">
      <summary>See what didn’t save ({items.length})</summary>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <div>
              <strong>{describe(item)}</strong>
              <span>{item.error || `The server rejected this change (${item.status || 'unknown reason'}).`}</span>
              <small>{new Date(item.createdAt).toLocaleString()}</small>
            </div>
            <button type="button" className="sync-status-button" onClick={() => discard(item.id)}>
              {confirming === item.id ? 'Confirm discard' : 'Discard'}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
