async function readResponse(response, fallback) {
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('The server returned an invalid response.');
  }
  if (!response.ok) throw new Error(result.error || fallback);
  return result;
}

export async function loadVisitorIntake(branchId) {
  const response = await fetch(`/api/visitor-intake?branchId=${encodeURIComponent(branchId)}`);
  return readResponse(response, 'Could not load visitor registration.');
}

export async function submitVisitorRegistration(branchId, payload) {
  const response = await fetch(`/api/visitor-intake?branchId=${encodeURIComponent(branchId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readResponse(response, 'Could not submit visitor registration.');
}

export async function loadVisitorRegistrations({ branchId, status = 'pending' } = {}) {
  const params = new URLSearchParams({ status });
  if (branchId) params.set('branchId', branchId);
  const response = await fetch(`/api/visitor-registrations?${params.toString()}`, {
    headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` },
  });
  return readResponse(response, 'Could not load visitor registrations.');
}

export async function reviewVisitorRegistration(id, action) {
  const response = await fetch(`/api/visitor-registrations?id=${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${localStorage.getItem('token') || ''}`,
    },
    body: JSON.stringify({ action }),
  });
  return readResponse(response, 'Could not update visitor registration.');
}
