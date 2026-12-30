// Who may do what. Branch scoping is checked separately by each endpoint.
const ADMINS = ['national_admin', 'territory_admin', 'branch_admin'];
const STAFF = ['fellowship_leader', 'department_head', 'campus_staff']; // add and edit, never delete
const VOLUNTEER_HIDDEN = /^(welfare|call-center|users|staff)/;
const VOLUNTEER_WRITES = ['checkins', 'attendance-registers', 'members', 'event-rsvps', 'department-attendance'];

function can(role, resource, method = 'GET') {
  if (ADMINS.includes(role)) return true;
  if (STAFF.includes(role)) return method !== 'DELETE';
  if (role !== 'checkin_volunteer') return false;
  if (method === 'GET') return !VOLUNTEER_HIDDEN.test(resource);
  if (resource === 'members') return method === 'POST';
  return method !== 'DELETE' && VOLUNTEER_WRITES.includes(resource);
}

module.exports = { can };
