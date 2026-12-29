export async function loadBranchOverview(branchId, { onCached } = {}) {
  if (!branchId) return null;
  try {
    const cached = JSON.parse(localStorage.getItem(`branch-overview:${branchId}`) || 'null');
    if (cached) onCached?.(cached);
  } catch {
    // Ignore unavailable or malformed cache data.
  }
  const res = await fetch(`/api/branch-overview?branchId=${branchId}`, {
    headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` },
  });
  if (!res.ok) return null;
  const fresh = await res.json();
  try {
    localStorage.setItem(`branch-overview:${branchId}`, JSON.stringify(fresh));
  } catch {
    // The app can continue with the current response without local persistence.
  }
  onCached?.(fresh);
  return fresh;
}
