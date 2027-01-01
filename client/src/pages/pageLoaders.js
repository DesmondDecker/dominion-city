export const pageLoaders = {
  setup: () => import('./Setup'),
  acceptInvite: () => import('./AcceptInvite'),
  branches: () => import('./Branches'),
  territories: () => import('./Territories'),
  members: () => import('./Members'),
  callCenter: () => import('./CallCenter'),
  memberDetail: () => import('./MemberDetail'),
  welfareDashboard: () => import('./WelfareDashboard'),
  welfareCaseDetail: () => import('./WelfareCaseDetail'),
  events: () => import('./Events'),
  eventDetail: () => import('./EventDetail'),
  departments: () => import('./Departments'),
  createDepartment: () => import('./CreateDepartment'),
  departmentDetail: () => import('./DepartmentDetail'),
  attendance: () => import('./Attendance'),
  admin: () => import('./Admin'),
  visitors: () => import('./Visitors'),
  visitorIntake: () => import('./VisitorIntake'),
};

const routeLoaders = {
  '/setup': pageLoaders.setup,
  '/accept-invite': pageLoaders.acceptInvite,
  '/branches': pageLoaders.branches,
  '/territories': pageLoaders.territories,
  '/members': pageLoaders.members,
  '/call-center': pageLoaders.callCenter,
  '/welfare': pageLoaders.welfareDashboard,
  '/events': pageLoaders.events,
  '/departments': pageLoaders.departments,
  '/departments/new': pageLoaders.createDepartment,
  '/checkin': pageLoaders.attendance,
  '/admin': pageLoaders.admin,
  '/visitors': pageLoaders.visitors,
};

const parameterizedRoutes = [
  [/^\/visit\/[^/]+$/, pageLoaders.visitorIntake],
  [/^\/members\/[^/]+$/, pageLoaders.memberDetail],
  [/^\/welfare\/[^/]+$/, pageLoaders.welfareCaseDetail],
  [/^\/events\/[^/]+$/, pageLoaders.eventDetail],
  [/^\/departments\/[^/]+$/, pageLoaders.departmentDetail],
];

export function preloadRoutePage(pathname) {
  const loader = routeLoaders[pathname] || parameterizedRoutes.find(([pattern]) => pattern.test(pathname))?.[1];
  return loader?.();
}
