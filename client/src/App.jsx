import { lazy, Suspense, useEffect, useRef } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import ErrorBoundary from './components/ErrorBoundary';
import { lazy as lazyPage } from 'react';
const Staff = lazyPage(() => import('./pages/Staff'));
const ResetPassword = lazyPage(() => import('./pages/ResetPassword'));
const Developer = lazyPage(() => import('./pages/Developer'));
import Layout from './components/Layout';
import RequireAuth from './components/RequireAuth';
import { reportRouteReady } from './lib/performance';
import Overview from './pages/Overview';
import { pageLoaders } from './pages/pageLoaders';
import Login from './pages/Login';

const Setup = lazy(pageLoaders.setup);
const AcceptInvite = lazy(pageLoaders.acceptInvite);
const Branches = lazy(pageLoaders.branches);
const Territories = lazy(pageLoaders.territories);
const Members = lazy(pageLoaders.members);
const CallCenter = lazy(pageLoaders.callCenter);
const MemberDetail = lazy(pageLoaders.memberDetail);
const WelfareDashboard = lazy(pageLoaders.welfareDashboard);
const WelfareCaseDetail = lazy(pageLoaders.welfareCaseDetail);
const Events = lazy(pageLoaders.events);
const EventDetail = lazy(pageLoaders.eventDetail);
const Departments = lazy(pageLoaders.departments);
const CreateDepartment = lazy(pageLoaders.createDepartment);
const DepartmentDetail = lazy(pageLoaders.departmentDetail);
const Attendance = lazy(pageLoaders.attendance);
const Admin = lazy(pageLoaders.admin);
const Visitors = lazy(pageLoaders.visitors);
const VisitorIntake = lazy(pageLoaders.visitorIntake);
let initialNavigationPending = true;

function LoadPage({ page: Page }) {
  const location = useLocation();
  const routeStart = useRef({
    pathname: location.pathname,
    startedAt: initialNavigationPending ? 0 : performance.now(),
  });
  if (routeStart.current.pathname !== location.pathname) {
    routeStart.current = { pathname: location.pathname, startedAt: performance.now() };
  }
  return (
    <ErrorBoundary key={location.pathname}>
    <Suspense fallback={<PageLoading />}>
      <PageReady pathname={location.pathname} routeStart={routeStart}>
        <Page />
      </PageReady>
    </Suspense>
    </ErrorBoundary>
  );
}

function PageReady({ pathname, routeStart, children }) {
  useEffect(() => {
    reportRouteReady(pathname, performance.now() - routeStart.current.startedAt);
    initialNavigationPending = false;
  }, [pathname, routeStart]);
  return children;
}

function PageLoading() {
  return (
    <div className="route-loading" role="status" aria-label="Loading page">
      <span className="route-loading-bar route-loading-bar-title" />
      <span className="route-loading-bar route-loading-bar-short" />
      <span className="route-loading-card" />
    </div>
  );
}

export default function App() {
  return (
    <div className="app-frame">
      <div className="app-route-content">
        <Routes>
          <Route path="/reset-password" element={<LoadPage page={ResetPassword} />} />
          <Route path="/login" element={<LoadPage page={Login} />} />
          <Route path="/setup" element={<LoadPage page={Setup} />} />
          <Route path="/accept-invite" element={<LoadPage page={AcceptInvite} />} />
          <Route path="/visit/:branchId" element={<LoadPage page={VisitorIntake} />} />
          <Route element={<RequireAuth />}>
            <Route element={<Layout />}>
              <Route path="/" element={<LoadPage page={Overview} />} />
              <Route path="/branches" element={<LoadPage page={Branches} />} />
              <Route path="/territories" element={<LoadPage page={Territories} />} />
              <Route path="/members" element={<LoadPage page={Members} />} />
              <Route path="/call-center" element={<LoadPage page={CallCenter} />} />
              <Route path="/members/:id" element={<LoadPage page={MemberDetail} />} />
              <Route path="/welfare" element={<LoadPage page={WelfareDashboard} />} />
              <Route path="/welfare/:id" element={<LoadPage page={WelfareCaseDetail} />} />
              <Route path="/events" element={<LoadPage page={Events} />} />
              <Route path="/events/:id" element={<LoadPage page={EventDetail} />} />
              <Route path="/departments" element={<LoadPage page={Departments} />} />
              <Route path="/departments/new" element={<LoadPage page={CreateDepartment} />} />
              <Route path="/departments/:id" element={<LoadPage page={DepartmentDetail} />} />
              <Route path="/staff" element={<LoadPage page={Staff} />} />
              <Route path="/developer" element={<LoadPage page={Developer} />} />
              <Route path="/checkin" element={<LoadPage page={Attendance} />} />
              <Route path="/admin" element={<LoadPage page={Admin} />} />
              <Route path="/visitors" element={<LoadPage page={Visitors} />} />
              {/* Not built yet — placeholder instead of a blank page */}
              <Route path="/giving" element={<Navigate to="/" replace />} />
              <Route path="/pastoral-care" element={<Navigate to="/" replace />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Route>
        </Routes>
      </div>
      <footer className="app-attribution">Powered by <strong>Summit Technologies</strong></footer>
    </div>
  );
}
