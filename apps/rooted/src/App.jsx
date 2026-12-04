import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import i18n from './i18n/index.js';
import { hasSeats, isModuleEnabled } from '@rooted/shared/utils';
import { AuthProvider } from './contexts/AuthContext.jsx';
import { useAuth } from './contexts/useAuth.js';
import HomePage from './pages/marketing/HomePage.jsx';
import SelectTenantPage from './pages/auth/SelectTenantPage.jsx';
import ImpersonateCallbackPage from './pages/auth/ImpersonateCallbackPage.jsx';
import SetPasswordPage from './pages/auth/SetPasswordPage.jsx';
import RegisterPage from './pages/auth/RegisterPage.jsx';
import CheckEmailPage from './pages/auth/CheckEmailPage.jsx';
import VerifyEmailPage from './pages/auth/VerifyEmailPage.jsx';
import ForgotPasswordPage from './pages/auth/ForgotPasswordPage.jsx';
import OnboardingPage from './pages/org/OnboardingPage.jsx';
import CreateOrgPage from './pages/org/CreateOrgPage.jsx';
import JoinOrgPage from './pages/org/JoinOrgPage.jsx';
import AccountSettingsPage from './pages/account/AccountSettingsPage.jsx';
import HelpPage from './pages/help/HelpPage.jsx';
import PrivacyPolicyPage from './pages/legal/PrivacyPolicyPage.jsx';
import TermsPage from './pages/legal/TermsPage.jsx';
import AccountDeletionPage from './pages/legal/AccountDeletionPage.jsx';
import MembersPage from './pages/tenant/MembersPage.jsx';
import JoinPolicyPage from './pages/tenant/JoinPolicyPage.jsx';
import CloseOrgPage from './pages/tenant/CloseOrgPage.jsx';
import CentreSettingsPage from './pages/tenant/CentreSettingsPage.jsx';
import ReportCardSettingsPage from './pages/tenant/ReportCardSettingsPage.jsx';
import OrgProfilePage from './pages/tenant/OrgProfilePage.jsx';
import OrgHomePage from './pages/org/OrgHomePage.jsx';
import SeatsPage from './pages/academic/SeatsPage.jsx';
import SellPage from './pages/fee/SellPage.jsx';
import FrontDeskPage from './pages/academic/FrontDeskPage.jsx';
import StudyCenterReportsPage from './pages/academic/StudyCenterReportsPage.jsx';
import DiscountsPage from './pages/fee/DiscountsPage.jsx';
import FinancePage from './pages/fee/FinancePage.jsx';
import PendingFeesPage from './pages/fee/PendingFeesPage.jsx';
import SeatMapPage from './pages/academic/SeatMapPage.jsx';
import MySeatPage from './pages/me/MySeatPage.jsx';
import ScanCheckInPage from './pages/me/ScanCheckInPage.jsx';
import AppShell from './components/layout/AppShell.jsx';
import DashboardPage from './pages/admin/DashboardPage.jsx';
import TenantsPage from './pages/admin/TenantsPage.jsx';
import TenantDetailPage from './pages/admin/TenantDetailPage.jsx';
import AuditPage from './pages/admin/AuditPage.jsx';
import RequestLogsPage from './pages/admin/RequestLogsPage.jsx';
import EmailLogsPage from './pages/admin/EmailLogsPage.jsx';
import FlagsPage from './pages/admin/FlagsPage.jsx';
import FeedbackPage from './pages/admin/FeedbackPage.jsx';
import UsersPage from './pages/admin/UsersPage.jsx';
import AcademicYearsPage from './pages/academic/AcademicYearsPage.jsx';
import ClassesSectionsPage from './pages/academic/ClassesSectionsPage.jsx';
import StudentsPage from './pages/academic/StudentsPage.jsx';
import StudentDetailPage from './pages/academic/StudentDetailPage.jsx';
import AttendancePage from './pages/academic/AttendancePage.jsx';
import SessionsPage from './pages/academic/SessionsPage.jsx';
import TestsPage from './pages/academic/TestsPage.jsx';
import LeadsPage from './pages/academic/LeadsPage.jsx';
import LeadReportPage from './pages/academic/LeadReportPage.jsx';
import TestDetailPage from './pages/academic/TestDetailPage.jsx';
import MarkSessionPage from './pages/academic/MarkSessionPage.jsx';
import MySessionsPage from './pages/me/MySessionsPage.jsx';
import MyTestsPage from './pages/me/MyTestsPage.jsx';
import AttendanceReportPage from './pages/academic/AttendanceReportPage.jsx';
import GradesPage from './pages/academic/GradesPage.jsx';
import GradeReportPage from './pages/academic/GradeReportPage.jsx';
import TimetablePage from './pages/academic/TimetablePage.jsx';
import SubjectsPage from './pages/academic/SubjectsPage.jsx';
import MySchedulePage from './pages/academic/MySchedulePage.jsx';
import MyClassesPage from './pages/academic/MyClassesPage.jsx';
import ReportCardPage from './pages/academic/ReportCardPage.jsx';
import MyTimetablePage from './pages/me/MyTimetablePage.jsx';
import MyAttendancePage from './pages/me/MyAttendancePage.jsx';
import MyGradesPage from './pages/me/MyGradesPage.jsx';
import MyFeesPage from './pages/me/MyFeesPage.jsx';
import AcademicSummaryPage from './pages/dashboard/AcademicSummaryPage.jsx';
import FinanceSummaryPage from './pages/dashboard/FinanceSummaryPage.jsx';
import StaffSummaryPage from './pages/dashboard/StaffSummaryPage.jsx';
import StaffPage from './pages/staff/StaffPage.jsx';
import StaffDetailPage from './pages/staff/StaffDetailPage.jsx';
import LeaveRequestsPage from './pages/staff/LeaveRequestsPage.jsx';
import SalaryPage from './pages/staff/SalaryPage.jsx';
import SalaryStructuresPage from './pages/staff/SalaryStructuresPage.jsx';
import ExpensesPage from './pages/expense/ExpensesPage.jsx';
import CentreExpensesPage from './pages/expense/CentreExpensesPage.jsx';
import BudgetsPage from './pages/expense/BudgetsPage.jsx';
import FeesPage from './pages/fee/FeesPage.jsx';
import FeeStructuresPage from './pages/fee/FeeStructuresPage.jsx';
import InventoryPage from './pages/inventory/InventoryPage.jsx';
import DepreciationPage from './pages/inventory/DepreciationPage.jsx';
import SetupWizardPage from './pages/tenant/SetupWizardPage.jsx';
import { Toaster } from './components/ui/sonner.jsx';
import { RouteStatus } from './components/layout/RouteStatus.jsx';
import './index.css';

// A failed load must never pass for an empty list. Pages that handle their own
// errors still do; this catches the rest. Only network failures and 5xx: a 403
// or 404 is often an expected answer that the page already explains. One toast
// id, so a page with ten failing queries shows one message.
const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (err) => {
      const status = err?.response?.status;
      if (status && status < 500) return;
      toast.error(i18n.t(status ? 'common.serverError' : 'common.loadFailed'), {
        id: 'query-load-failed',
      });
    },
  }),
});

// Where a signed-out visitor is sent: the sign-in page, with a way back here.
function LoginRedirect() {
  const { pathname, search } = useLocation();
  const next = encodeURIComponent(pathname + search);
  return <Navigate to={`/login?next=${next}`} replace />;
}

function ProtectedRoute({ children }) {
  const { accessToken, user, loading } = useAuth();
  if (loading) return null;
  if (!accessToken) return <LoginRedirect />;
  // Render nothing rather than redirecting when the user has not loaded yet —
  // AuthContext drops the token outright if /auth/me fails, so this is a
  // brief in-flight state, not a stuck one.
  if (!user) return null;

  // A super_admin reaches tenants by impersonation, never by membership, so
  // none of the organization checks below apply to them.
  if (user.systemRole !== 'super_admin') {
    // Belongs to nothing yet. Without this the first thing a newly verified
    // user saw was /dashboard fetching /tenant/settings, resolveTenant()
    // 404ing for want of a tenantId claim, and a broken card explaining
    // nothing.
    if ((user.orgs ?? []).length === 0) return <Navigate to="/onboarding" replace />;
    // Belongs to something, but this session is not scoped to one — pick.
    //
    // Only for tenant-scoped routes, and only when there is genuinely nothing
    // selected. /select-tenant is itself reachable while a tenantId exists:
    // /auth/me derives one from the request Host, so a multi-org user who has
    // chosen nothing still arrives with a tenantId and would otherwise be
    // bounced off the very page that lets them choose.
    if (!user.tenantId) return <Navigate to="/select-tenant" replace />;
  }

  return children;
}

/** Authenticated, but deliberately outside the tenant-scoped AppShell. */
function PortalRoute({ children }) {
  const { accessToken, user, loading } = useAuth();
  if (loading) return null;
  if (!accessToken) return <LoginRedirect />;
  if (!user) return null;
  return children;
}

function RequireSystemRole({ roles, children }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!roles.includes(user?.systemRole)) return <RouteStatus kind="noAccess" />;
  return children;
}

function RequireModuleEnabled({ moduleName, children }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!isModuleEnabled(user, moduleName)) return <RouteStatus kind="moduleOff" />;
  return children;
}

// A study center records expenses on one simple page; every other org keeps the
// approval-queue page.
function ExpensesRoute() {
  const { user } = useAuth();
  return hasSeats(user?.orgType) ? <CentreExpensesPage /> : <ExpensesPage />;
}

function RequirePermission({ permission, children }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  // Not a redirect: see ProtectedRoute — permissions can't be evaluated until
  // `user` has loaded, so wait rather than bounce.
  if (!user) return null;
  // Backend already folds an active impersonation session into `permissions`
  // (see GET /auth/me) — a bare super_admin token with no impersonation claim
  // gets none, so it must not be special-cased here.
  const allowed = (user?.permissions ?? []).includes(permission);
  if (!allowed) return <RouteStatus kind="noAccess" />;
  return children;
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<HomePage />} />
      <Route path="/select-tenant" element={<SelectTenantPage />} />
      <Route path="/impersonate" element={<ImpersonateCallbackPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/check-email" element={<CheckEmailPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      {/* Public on purpose: Play Console requires the privacy policy and the
          data-deletion URL to be reachable without an account, and a reviewer
          opens both before signing in. */}
      <Route path="/legal/privacy" element={<PrivacyPolicyPage />} />
      <Route path="/legal/terms" element={<TermsPage />} />
      <Route path="/legal/account-deletion" element={<AccountDeletionPage />} />
      <Route path="/accept-invite" element={<SetPasswordPage mode="invite" />} />
      <Route path="/reset-password" element={<SetPasswordPage mode="reset" />} />
      <Route
        path="/onboarding"
        element={
          <PortalRoute>
            <OnboardingPage />
          </PortalRoute>
        }
      />
      <Route
        path="/orgs/new"
        element={
          <PortalRoute>
            <CreateOrgPage />
          </PortalRoute>
        }
      />
      <Route
        path="/orgs/join"
        element={
          <PortalRoute>
            <JoinOrgPage />
          </PortalRoute>
        }
      />
      <Route path="/" element={<HomePage />} />
      <Route
        element={
          <ProtectedRoute>
            <AppShell />
          </ProtectedRoute>
        }
      >
        <Route path="/home" element={<OrgHomePage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route
          path="/tenants"
          element={
            <RequireSystemRole roles={['super_admin']}>
              <TenantsPage />
            </RequireSystemRole>
          }
        />
        <Route
          path="/tenants/:id"
          element={
            <RequireSystemRole roles={['super_admin']}>
              <TenantDetailPage />
            </RequireSystemRole>
          }
        />
        <Route
          path="/audit"
          element={
            <RequireSystemRole roles={['super_admin']}>
              <AuditPage />
            </RequireSystemRole>
          }
        />
        <Route
          path="/request-logs"
          element={
            <RequireSystemRole roles={['super_admin']}>
              <RequestLogsPage />
            </RequireSystemRole>
          }
        />
        <Route
          path="/email-logs"
          element={
            <RequireSystemRole roles={['super_admin']}>
              <EmailLogsPage />
            </RequireSystemRole>
          }
        />
        <Route
          path="/flags"
          element={
            <RequireSystemRole roles={['super_admin']}>
              <FlagsPage />
            </RequireSystemRole>
          }
        />
        <Route
          path="/users"
          element={
            <RequireSystemRole roles={['super_admin']}>
              <UsersPage />
            </RequireSystemRole>
          }
        />
        <Route
          path="/feedback"
          element={
            <RequireSystemRole roles={['super_admin']}>
              <FeedbackPage />
            </RequireSystemRole>
          }
        />
        <Route
          element={
            <RequireModuleEnabled moduleName="academic">
              <Outlet />
            </RequireModuleEnabled>
          }
        >
          <Route
            path="/academic/years"
            element={
              <RequirePermission permission="students:read">
                <AcademicYearsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/classes-sections"
            element={
              <RequirePermission permission="students:read">
                <ClassesSectionsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/subjects"
            element={
              <RequirePermission permission="students:read">
                <SubjectsPage />
              </RequirePermission>
            }
          />
          <Route path="/academic/teaching" element={<Navigate to="/academic/subjects" replace />} />
          <Route
            path="/academic/students"
            element={
              <RequirePermission permission="students:read">
                <StudentsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/students/:id"
            element={
              <RequirePermission permission="students:read">
                <StudentDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/attendance"
            element={
              <RequirePermission permission="attendance:read">
                <AttendancePage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/sessions"
            element={
              <RequirePermission permission="attendance:read">
                <SessionsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/leads"
            element={
              <RequirePermission permission="leads:read">
                <LeadsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/leads/report"
            element={
              <RequirePermission permission="leads:read">
                <LeadReportPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/tests"
            element={
              <RequirePermission permission="grades:read">
                <TestsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/tests/:id"
            element={
              <RequirePermission permission="grades:read">
                <TestDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/sessions/:id/mark"
            element={
              <RequirePermission permission="attendance:write">
                <MarkSessionPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/attendance/report"
            element={
              <RequirePermission permission="attendance:read">
                <AttendanceReportPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/grades"
            element={
              <RequirePermission permission="grades:read">
                <GradesPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/grades/report"
            element={
              <RequirePermission permission="grades:read">
                <GradeReportPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/timetable"
            element={
              <RequirePermission permission="students:read">
                <TimetablePage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/my-classes"
            element={
              <RequirePermission permission="attendance:write">
                <MyClassesPage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/my-timetable"
            element={
              <RequirePermission permission="students:read">
                <MySchedulePage />
              </RequirePermission>
            }
          />
          <Route
            path="/academic/report-cards"
            element={
              <RequirePermission permission="grades:read">
                <ReportCardPage />
              </RequirePermission>
            }
          />
          <Route
            path="/dashboard/academic"
            element={
              <RequirePermission permission="attendance:read">
                <AcademicSummaryPage />
              </RequirePermission>
            }
          />
          <Route
            path="/me/timetable"
            element={
              <RequirePermission permission="self:timetable:read">
                <MyTimetablePage />
              </RequirePermission>
            }
          />
          <Route
            path="/me/attendance"
            element={
              <RequirePermission permission="self:attendance:read">
                <MyAttendancePage />
              </RequirePermission>
            }
          />
          <Route
            path="/me/sessions"
            element={
              <RequirePermission permission="self:attendance:read">
                <MySessionsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/me/tests"
            element={
              <RequirePermission permission="self:grades:read">
                <MyTestsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/me/grades"
            element={
              <RequirePermission permission="self:grades:read">
                <MyGradesPage />
              </RequirePermission>
            }
          />
        </Route>
        <Route
          element={
            <RequireModuleEnabled moduleName="staff">
              <Outlet />
            </RequireModuleEnabled>
          }
        >
          <Route
            path="/staff"
            element={
              <RequirePermission permission="staff:read">
                <StaffPage />
              </RequirePermission>
            }
          />
          <Route
            path="/staff/:id"
            element={
              <RequirePermission permission="staff:read">
                <StaffDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="/staff/leaves"
            element={
              <RequirePermission permission="leave:read">
                <LeaveRequestsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/staff/salary"
            element={
              <RequirePermission permission="payroll:read">
                <SalaryPage />
              </RequirePermission>
            }
          />
          <Route
            path="/staff/salary-structures"
            element={
              <RequirePermission permission="payroll:read">
                <SalaryStructuresPage />
              </RequirePermission>
            }
          />
          <Route
            path="/dashboard/staff"
            element={
              <RequirePermission permission="leave:read">
                <StaffSummaryPage />
              </RequirePermission>
            }
          />
        </Route>
        <Route
          element={
            <RequireModuleEnabled moduleName="expense">
              <Outlet />
            </RequireModuleEnabled>
          }
        >
          <Route
            path="/expense"
            element={
              <RequirePermission permission="expense:read">
                <ExpensesRoute />
              </RequirePermission>
            }
          />
          <Route
            path="/expense/budgets"
            element={
              <RequirePermission permission="expense:read">
                <BudgetsPage />
              </RequirePermission>
            }
          />
        </Route>
        <Route
          element={
            <RequireModuleEnabled moduleName="fee">
              <Outlet />
            </RequireModuleEnabled>
          }
        >
          <Route
            path="/fee"
            element={
              <RequirePermission permission="fees:read">
                <FeesPage />
              </RequirePermission>
            }
          />
          <Route
            path="/fee/structures"
            element={
              <RequirePermission permission="fees:read">
                <FeeStructuresPage />
              </RequirePermission>
            }
          />
          <Route
            path="/dashboard/finance"
            element={
              <RequirePermission permission="fees:read">
                <FinanceSummaryPage />
              </RequirePermission>
            }
          />
          <Route
            path="/me/fees"
            element={
              <RequirePermission permission="self:fees:read">
                <MyFeesPage />
              </RequirePermission>
            }
          />
        </Route>
        <Route
          element={
            <RequireModuleEnabled moduleName="inventory">
              <Outlet />
            </RequireModuleEnabled>
          }
        >
          <Route
            path="/inventory"
            element={
              <RequirePermission permission="inventory:read">
                <InventoryPage />
              </RequirePermission>
            }
          />
          <Route
            path="/inventory/depreciation"
            element={
              <RequirePermission permission="inventory:read">
                <DepreciationPage />
              </RequirePermission>
            }
          />
        </Route>
        {/* Account settings are personal, not tenant-scoped — every signed-in
            user has them regardless of role. */}
        <Route path="/settings/account" element={<AccountSettingsPage />} />
        <Route path="/help" element={<HelpPage />} />
        <Route
          path="/tenant/members"
          element={
            <RequirePermission permission="roles:read">
              <MembersPage />
            </RequirePermission>
          }
        />
        <Route
          path="/tenant/join-policy"
          element={
            <RequirePermission permission="tenant:admin">
              <JoinPolicyPage />
            </RequirePermission>
          }
        />
        <Route
          path="/tenant/close"
          element={
            <RequirePermission permission="tenant:admin">
              <CloseOrgPage />
            </RequirePermission>
          }
        />
        <Route
          path="/academic/study-center-reports"
          element={
            <RequirePermission permission="attendance:read">
              <StudyCenterReportsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/desk"
          element={
            <RequirePermission permission="attendance:write">
              <FrontDeskPage />
            </RequirePermission>
          }
        />
        <Route
          path="/fee/sell"
          element={
            <RequirePermission permission="fees:collect">
              <SellPage />
            </RequirePermission>
          }
        />
        <Route
          path="/fee/discounts"
          element={
            <RequirePermission permission="tenant:admin">
              <DiscountsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/fee/pending"
          element={
            <RequirePermission permission="fees:read">
              <PendingFeesPage />
            </RequirePermission>
          }
        />
        <Route
          path="/fee/finance"
          element={
            <RequirePermission permission="tenant:admin">
              <FinancePage />
            </RequirePermission>
          }
        />
        <Route
          path="/academic/seats"
          element={
            <RequirePermission permission="students:write">
              <SeatsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/academic/seat-map"
          element={
            <RequirePermission permission="students:read">
              <SeatMapPage />
            </RequirePermission>
          }
        />
        <Route
          path="/me/seat"
          element={
            <RequirePermission permission="self:seat:read">
              <MySeatPage />
            </RequirePermission>
          }
        />
        <Route
          path="/me/scan"
          element={
            <RequirePermission permission="self:seat:write">
              <ScanCheckInPage />
            </RequirePermission>
          }
        />
        <Route
          path="/tenant/centre"
          element={
            <RequirePermission permission="tenant:admin">
              <CentreSettingsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/tenant/report-card"
          element={
            <RequirePermission permission="tenant:admin">
              <ReportCardSettingsPage />
            </RequirePermission>
          }
        />
        {/* No permission: every member may read their org's profile; only
            tenant:admin sees the edit form (the page checks it itself). */}
        <Route path="/tenant/profile" element={<OrgProfilePage />} />
        <Route path="/setup" element={<SetupWizardPage />} />
        <Route path="*" element={<RouteStatus kind="notFound" />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <AppRoutes />
          <Toaster richColors closeButton position="top-right" />
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
