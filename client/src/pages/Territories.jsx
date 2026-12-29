import { useEffect, useState } from 'react';
import { loadTerritories, createTerritory, updateTerritory, loadTerritoryStats } from '../lib/territories';
import { ensureChurchId } from '../lib/church';
import { getCurrentUser } from '../lib/session';

const inputStyle = {
  width: '100%',
  padding: '9px 12px',
  border: '1px solid var(--line)',
  borderRadius: 8,
  fontSize: 14,
};

export default function Territories() {
  const user = getCurrentUser();
  const canManage = user?.role === 'national_admin';
  const [territories, setTerritories] = useState([]);
  const [stats, setStats] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editingTerritory, setEditingTerritory] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    refresh();
  }, []);

  async function refresh() {
    try {
      const territoryList = await loadTerritories({ onCached: setTerritories });
      setTerritories(territoryList);
      try {
        setStats(await loadTerritoryStats());
        setError('');
      } catch {
        setStats(null);
        setError('Territories loaded, but statistics are unavailable. Check your connection and try again.');
      }
    } catch {
      setError('Could not load territories. Check your connection and try again.');
    }
  }

  async function handleSave(form) {
    setError('');
    try {
      if (editingTerritory) {
        await updateTerritory(editingTerritory._id, {
          name: form.name,
          parentTerritory: form.parentTerritory || null,
        });
      } else {
        const church = await ensureChurchId();
        await createTerritory({
          name: form.name,
          type: form.type,
          ...(church ? { church } : {}),
          parentTerritory: form.parentTerritory || null,
        });
      }
      setShowForm(false);
      setEditingTerritory(null);
      await refresh();
    } catch {
      setError('Could not save this territory. Check the hierarchy and try again.');
    }
  }

  // A branch contributes to its assigned territory and each ancestor.
  const byTerritory = {};
  const territoriesById = new Map(territories.map((territory) => [String(territory._id), territory]));
  if (stats) {
    for (const branch of stats.branches) {
      if (!branch.territory) {
        if (!byTerritory.unassigned) byTerritory.unassigned = { members: 0, checkedInToday: 0, branchCount: 0 };
        byTerritory.unassigned.members += branch.members || 0;
        byTerritory.unassigned.checkedInToday += branch.checkedInToday || 0;
        byTerritory.unassigned.branchCount += 1;
        continue;
      }

      const visited = new Set();
      let territory = territoriesById.get(String(branch.territory));
      while (territory && !visited.has(String(territory._id))) {
        const key = String(territory._id);
        visited.add(key);
        if (!byTerritory[key]) byTerritory[key] = { members: 0, checkedInToday: 0, branchCount: 0 };
        byTerritory[key].members += branch.members || 0;
        byTerritory[key].checkedInToday += branch.checkedInToday || 0;
        byTerritory[key].branchCount += 1;
        territory = territory.parentTerritory
          ? territoriesById.get(String(territory.parentTerritory))
          : null;
      }
    }
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24 }}>
        <div>
          <h1>Territories</h1>
          <p style={{ color: 'var(--ink-500)', marginTop: 6 }}>
            Continents, countries, and regions — how branches roll up across a global footprint.
          </p>
        </div>
        {canManage && <button
          className="btn btn-primary"
          onClick={() => { setEditingTerritory(null); setShowForm(true); }}
        >
          Add territory
        </button>}
      </div>

      {error && <p role="alert" style={{ color: 'var(--warn-text)', marginBottom: 16 }}>{error}</p>}
      {(showForm || editingTerritory) && (
        <NewTerritoryForm
          territories={territories}
          initialValues={editingTerritory}
          onCancel={() => { setShowForm(false); setEditingTerritory(null); }}
          onSubmit={handleSave}
        />
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 14 }}>
        {!error && territories.length === 0 && <p style={{ color: 'var(--ink-500)' }}>No territories yet — add the first one above.</p>}
        {territories.map((territory) => {
          const statsForTerritory = byTerritory[String(territory._id)] || { members: 0, checkedInToday: 0, branchCount: 0 };
          const parent = territoriesById.get(String(territory.parentTerritory));
          return (
            <div className="card" key={territory._id}>
              <p style={{ fontSize: 12, color: 'var(--ink-500)', textTransform: 'uppercase' }}>{territory.type}</p>
              <p style={{ fontFamily: 'var(--font-serif)', fontSize: 18, color: 'var(--navy-900)', margin: '4px 0' }}>
                {territory.name}
              </p>
              {parent && <p style={{ fontSize: 12, color: 'var(--ink-500)', marginBottom: 8 }}>Under {parent.name}</p>}
              <div style={{ display: 'flex', gap: 16, marginTop: 10, fontSize: 13 }}>
                <span><strong>{statsForTerritory.branchCount}</strong> branches</span>
                <span><strong>{statsForTerritory.members}</strong> members</span>
                <span><strong>{statsForTerritory.checkedInToday}</strong> checked in today</span>
              </div>
              {canManage && <button
                type="button"
                className="btn btn-secondary"
                style={{ marginTop: 14 }}
                onClick={() => {
                  setError('');
                  setShowForm(false);
                  setEditingTerritory(territory);
                }}
              >
                Edit territory
              </button>}
            </div>
          );
        })}
      </div>

      {stats && byTerritory.unassigned && (
        <p style={{ color: 'var(--ink-500)', fontSize: 13, marginTop: 20 }}>
          {byTerritory.unassigned.branchCount} branch(es) have no territory assigned yet — edit them from the Branches page.
        </p>
      )}
    </div>
  );
}

function NewTerritoryForm({ territories, initialValues, onCancel, onSubmit }) {
  const [form, setForm] = useState({
    name: initialValues?.name || '',
    type: initialValues?.type || 'country',
    parentTerritory: initialValues?.parentTerritory || '',
  });
  const [working, setWorking] = useState(false);
  const excludedIds = initialValues ? getDescendantIds(initialValues._id, territories) : new Set();
  const parentOptions = territories.filter((territory) => {
    if (excludedIds.has(String(territory._id))) return false;
    return form.type === 'country'
      ? territory.type === 'continent'
      : form.type === 'region' && territory.type === 'country';
  });

  return (
    <form
      className="card"
      style={{ marginBottom: 20, maxWidth: 480 }}
      onSubmit={async (event) => {
        event.preventDefault();
        setWorking(true);
        try {
          await onSubmit({ ...form, name: form.name.trim() });
        } finally {
          setWorking(false);
        }
      }}
    >
      <h2 style={{ marginBottom: 14 }}>{initialValues ? 'Edit territory' : 'New territory'}</h2>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
        <label style={{ gridColumn: '1 / -1', fontSize: 13, color: 'var(--ink-500)' }}>
          Name
          <input
            style={{ ...inputStyle, marginTop: 6 }}
            placeholder="e.g. West Africa, Sierra Leone"
            value={form.name}
            maxLength={120}
            required
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </label>
        {!initialValues && (
          <label style={{ gridColumn: '1 / -1', fontSize: 13, color: 'var(--ink-500)' }}>
            Territory type
            <select
              style={{ ...inputStyle, marginTop: 6 }}
              value={form.type}
              onChange={(event) => setForm({ ...form, type: event.target.value, parentTerritory: '' })}
            >
              <option value="continent">Continent</option>
              <option value="country">Country</option>
              <option value="region">Region</option>
            </select>
          </label>
        )}
        {parentOptions.length > 0 && (
          <label style={{ gridColumn: '1 / -1', fontSize: 13, color: 'var(--ink-500)' }}>
            Parent territory
            <select
              style={{ ...inputStyle, marginTop: 6 }}
              value={form.parentTerritory || ''}
              onChange={(event) => setForm({ ...form, parentTerritory: event.target.value })}
            >
              <option value="">No parent (top level)</option>
              {parentOptions.map((territory) => (
                <option key={territory._id} value={territory._id}>{territory.name}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="submit" className="btn btn-primary" disabled={!form.name.trim() || working}>
          {working ? 'Saving…' : initialValues ? 'Save changes' : 'Create territory'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function getDescendantIds(id, territories) {
  const descendants = new Set([String(id)]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const territory of territories) {
      if (descendants.has(String(territory.parentTerritory)) && !descendants.has(String(territory._id))) {
        descendants.add(String(territory._id));
        changed = true;
      }
    }
  }
  return descendants;
}
