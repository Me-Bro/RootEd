import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate } from 'react-router-dom';
import { isSelfScoped } from '@rooted/shared/constants';
import { hasCoachingOrg, hasSeats, isModuleEnabled } from '@rooted/shared/utils';
import api from '../../lib/api.js';
import { formatDate, formatDateTime, localDay } from '../../utils/intl.js';
import { useAuth } from '../../contexts/useAuth.js';
import { landsOnDesk } from '../../utils/deskView.js';
import { Card, CardContent } from '../../components/ui/Card.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { DataTable, TableRow, TableCell } from '../../components/ui/DataTable.jsx';
import { Input } from '../../components/ui/Input.jsx';
import { Button } from '../../components/ui/Button.jsx';
import AttentionStrip from '../../components/dashboard/AttentionStrip.jsx';
import SetupChecklist from '../../components/dashboard/SetupChecklist.jsx';
import StudySeatCard from '../../components/dashboard/StudySeatCard.jsx';
import LeadFollowUpCard from '../../components/dashboard/LeadFollowUpCard.jsx';
import KpiCard from '../../components/dashboard/KpiCard.jsx';
import MyClassesList from '../../components/academic/MyClassesList.jsx';
import TrendChart from '../../components/dashboard/TrendChart.jsx';
import {
  NowNextCard,
  AttendanceCard,
  FeeCard,
  GradesCard,
  ScheduleCard,
  SubjectSheet,
} from '../../components/dashboard/StudentHomeCards.jsx';
import { useNow } from '../../hooks/useNow.js';
import { gradedSubjectIds } from '../../utils/studentHome.js';

function StatCard({ label, value }) {
  return (
    <Card>
      <CardContent className="pt-4">
        <p className="text-sm font-medium text-muted-foreground">{label}</p>
        <p className="mt-2 text-3xl font-bold text-foreground">{value ?? '—'}</p>
      </CardContent>
    </Card>
  );
}

function useTenantsCount(status, enabled) {
  return useQuery({
    queryKey: ['tenants', 'count', status],
    queryFn: async () => {
      const params = { limit: 1 };
      if (status) params.status = status;
      const { data } = await api.get('/admin/tenants', { params });
      return data.total ?? 0;
    },
    enabled,
  });
}

function useRecentAudit(enabled) {
  return useQuery({
    queryKey: ['admin', 'audit', 'recent'],
    queryFn: async () => {
      const { data } = await api.get('/admin/audit', { params: { limit: 10 } });
      return data.logs ?? [];
    },
    enabled,
  });
}

function SuperAdminDashboard() {
  const { t } = useTranslation();
  const { data: totalTenants, isLoading: loadingTotal } = useTenantsCount(null, true);
  const { data: activeTenants, isLoading: loadingActive } = useTenantsCount('active', true);
  const { data: suspendedTenants, isLoading: loadingSuspended } = useTenantsCount(
    'suspended',
    true
  );
  const { data: archivedTenants, isLoading: loadingArchived } = useTenantsCount('archived', true);
  const { data: auditLogs, isLoading: loadingAudit } = useRecentAudit(true);

  const isLoading = loadingTotal || loadingActive || loadingSuspended || loadingArchived;

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label={t('dashboard.totalTenants')} value={isLoading ? '…' : totalTenants} />
        <StatCard
          label={t('dashboard.activeTenants')}
          value={loadingActive ? '…' : activeTenants}
        />
        <StatCard
          label={t('dashboard.suspended')}
          value={loadingSuspended ? '…' : suspendedTenants}
        />
        <StatCard label={t('dashboard.archived')} value={loadingArchived ? '…' : archivedTenants} />
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-base font-semibold text-foreground">{t('dashboard.recentActivity')}</h2>
        <DataTable
          headers={[
            t('dashboard.columnAction'),
            t('dashboard.columnActor'),
            t('dashboard.columnIp'),
            t('dashboard.columnTime'),
          ]}
          isLoading={loadingAudit}
          isEmpty={!auditLogs?.length}
          emptyMessage={t('dashboard.noAuditEntries')}
        >
          {auditLogs?.map((log) => (
            <TableRow key={log._id}>
              <TableCell className="font-mono text-xs text-foreground">{log.action}</TableCell>
              <TableCell className="text-muted-foreground truncate max-w-[120px]">
                {log.actorId ?? '—'}
              </TableCell>
              <TableCell className="text-muted-foreground">{log.ip ?? '—'}</TableCell>
              <TableCell className="text-muted-foreground">
                {log.at ? formatDateTime(log.at) : '—'}
              </TableCell>
            </TableRow>
          ))}
        </DataTable>
      </div>
    </>
  );
}

function TenantDashboard() {
  const { t } = useTranslation();
  const { data: tenant, isLoading } = useQuery({
    queryKey: ['tenant-settings'],
    queryFn: () => api.get('/tenant/settings').then((r) => r.data),
  });

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <StatCard label={t('dashboard.school')} value={isLoading ? '…' : tenant?.name} />
      <StatCard label={t('dashboard.plan')} value={isLoading ? '…' : tenant?.plan} />
      <StatCard label={t('common.status')} value={isLoading ? '…' : tenant?.status} />
      <StatCard label={t('dashboard.timezone')} value={isLoading ? '…' : tenant?.timezone} />
    </div>
  );
}

// A principal (or anyone else holding all 4 read permissions — tenant_admin
// included) sees the school-wide rollup below instead of the 4 metadata
// cards. Everyone else keeps seeing TenantDashboard, unchanged.
const SCHOOL_WIDE_PERMISSIONS = ['attendance:read', 'fees:read', 'leave:read', 'grades:read'];

function hasSchoolWideVisibility(user) {
  const permissions = user?.permissions ?? [];
  return SCHOOL_WIDE_PERMISSIONS.every((p) => permissions.includes(p));
}

// A student holds no tenant-wide permission at all — hasSchoolWideVisibility
// is always false for them — so without this branch they fell through to
// TenantDashboard and saw a metadata card meant for staff (school name,
// plan, status, timezone). Checked ahead of hasSchoolWideVisibility so the
// two branches never have to agree on precedence: the permission sets are
// disjoint by construction (see DEFAULT_ROLE_TEMPLATES.student).
function hasSelfScopedVisibility(user) {
  return (user?.permissions ?? []).some(isSelfScoped);
}

function TeacherDashboard() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const now = useNow();

  const { data: years = [] } = useQuery({
    queryKey: ['academic-years'],
    queryFn: () => api.get('/academic/years').then((r) => r.data),
  });
  const activeYearId = years.find((y) => y.isActive)?._id ?? '';
  // Same key as My Schedule, so the two share one fetch.
  const { data: timetable } = useQuery({
    queryKey: ['timetable', 'my-schedule', user?._id, activeYearId],
    queryFn: () =>
      api
        .get(`/academic/timetable?teacherId=${user._id}&yearId=${activeYearId}`)
        .then((r) => r.data),
    enabled: Boolean(user?._id) && Boolean(activeYearId),
  });

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <NowNextCard timetable={timetable} now={now} />
      </div>
      <div className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">{t('academic.myClasses.title')}</h2>
        <MyClassesList />
      </div>
    </div>
  );
}

function greetingKey(now) {
  const hour = now.getHours();
  if (hour < 12) return 'greetingMorning';
  return hour < 17 ? 'greetingAfternoon' : 'greetingEvening';
}

function StudentDashboard() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const academicEnabled = isModuleEnabled(user, 'academic');
  const feeEnabled = isModuleEnabled(user, 'fee');
  // A study center sells seats, not lessons: no timetable or grades, the seat leads.
  const seats = hasSeats(user?.orgType);
  const [subject, setSubject] = useState(null);

  const { data: profile, isLoading: loadingProfile } = useQuery({
    queryKey: ['me', 'profile'],
    queryFn: () => api.get('/me/profile').then((r) => r.data),
  });
  const isStudent = Boolean(profile?.isStudent);

  const { data: attendance = [], isLoading: loadingAttendance } = useQuery({
    queryKey: ['me', 'attendance', 'dashboard'],
    queryFn: () => api.get('/me/attendance').then((r) => r.data),
    enabled: isStudent && academicEnabled && !seats,
  });
  const { data: grades = [], isLoading: loadingGrades } = useQuery({
    queryKey: ['me', 'grades', 'dashboard'],
    queryFn: () => api.get('/me/grades').then((r) => r.data),
    enabled: isStudent && academicEnabled && !seats,
  });
  const {
    data: fees,
    isLoading: loadingFees,
    isError: feesError,
    refetch: refetchFees,
  } = useQuery({
    queryKey: ['me', 'fees', 'dashboard'],
    queryFn: () => api.get('/me/fees').then((r) => r.data),
    enabled: isStudent && feeEnabled,
  });
  const { data: timetable } = useQuery({
    queryKey: ['me', 'timetable'],
    queryFn: () => api.get('/me/timetable').then((r) => r.data),
    enabled: isStudent && academicEnabled && !seats,
  });
  const now = useNow();

  if (loadingProfile) return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;

  if (!isStudent) {
    return (
      <Card>
        <CardContent className="pt-4">
          <p className="text-sm text-muted-foreground">{t('dashboard.student.notLinked')}</p>
        </CardContent>
      </Card>
    );
  }

  const student = profile.student;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t(`dashboard.student.${greetingKey(now)}`, { name: student?.firstName ?? '' })}
        description={[profile.sectionLabel, formatDate(now)].filter(Boolean).join(' · ')}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {seats && <StudySeatCard />}
        {academicEnabled && !seats && (
          <ScheduleCard
            timetable={timetable}
            now={now}
            gradedSubjects={gradedSubjectIds(grades)}
            onOpenSubject={setSubject}
          />
        )}
        {academicEnabled && !seats && (
          <AttendanceCard records={attendance} now={now} loading={loadingAttendance} />
        )}
        {academicEnabled && !seats && (
          <GradesCard grades={grades} loading={loadingGrades} onOpenSubject={setSubject} />
        )}
        {feeEnabled && (
          <FeeCard
            fees={fees}
            now={now}
            loading={loadingFees}
            error={feesError}
            onRetry={refetchFees}
          />
        )}
      </div>
      <SubjectSheet subject={subject} grades={grades} onClose={() => setSubject(null)} />

      <div className="flex flex-wrap gap-2">
        {academicEnabled && (
          <>
            {!seats && (
              <Button variant="outline" onClick={() => navigate('/me/timetable')}>
                {t('dashboard.student.viewTimetable')}
              </Button>
            )}
            {!seats && (
              <Button variant="outline" onClick={() => navigate('/me/attendance')}>
                {t('dashboard.student.viewAttendance')}
              </Button>
            )}
            {!seats && (
              <Button variant="outline" onClick={() => navigate('/me/grades')}>
                {t('dashboard.student.viewGrades')}
              </Button>
            )}
          </>
        )}
        {feeEnabled && (
          <Button variant="outline" onClick={() => navigate('/me/fees')}>
            {t('dashboard.student.viewFees')}
          </Button>
        )}
      </div>
    </div>
  );
}

function todayParam() {
  return localDay();
}

function pct(numerator, denominator) {
  if (!denominator) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function tone(value, { good = 75, warn = 50 } = {}) {
  if (value === null || value === undefined) return 'warn';
  if (value >= good) return 'good';
  if (value >= warn) return 'warn';
  return 'bad';
}

function PrincipalDashboard() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const navigate = useNavigate();
  // A study center bills by cycle from each learner's own start date: no defaulters tile (its
  // Pending fees page is the list). A tuition center's overdue plans do count (TICKET-013).
  const seatsOrg = hasSeats(user?.orgType);
  const showDefaulters = !seatsOrg;
  const [selectedDate, setSelectedDate] = useState(todayParam());
  const [period, setPeriod] = useState('7d');
  const isToday = selectedDate === todayParam();

  const { data: tenant } = useQuery({
    queryKey: ['tenant-settings'],
    queryFn: () => api.get('/tenant/settings').then((r) => r.data),
  });

  // Self-lookup, no permission required — but a tenant_admin (who also
  // qualifies for this view) may have no linked StaffMember at all, so a 404
  // here is expected, not an error: fall back to a name-less greeting.
  const { data: staffMe } = useQuery({
    queryKey: ['staff', 'members', 'me'],
    queryFn: () => api.get('/staff/members/me').then((r) => r.data),
    retry: false,
    throwOnError: false,
  });

  const { data: totalStudents = 0 } = useQuery({
    queryKey: ['academic', 'students', 'count'],
    queryFn: () =>
      api
        .get('/academic/students', { params: { limit: 1, status: 'active' } })
        .then((r) => r.data.total ?? 0),
  });

  // A study center has no roll call: presence is who checked in (visits), not a mark.
  const { data: studentAttendance = [] } = useQuery({
    queryKey: ['academic', 'attendance', selectedDate, 'student'],
    queryFn: () =>
      api
        .get('/academic/attendance', { params: { date: selectedDate, entityType: 'student' } })
        .then((r) => r.data),
    enabled: !seatsOrg,
  });

  const { data: deskSummary } = useQuery({
    queryKey: ['visits', 'desk-summary'],
    queryFn: () => api.get('/academic/visits/desk/summary').then((r) => r.data),
    enabled: seatsOrg,
    refetchInterval: 60_000,
  });

  const { data: noShowData } = useQuery({
    queryKey: ['visits', 'no-shows', todayParam()],
    queryFn: () =>
      api
        .get('/academic/visits/reports/no-shows', { params: { date: todayParam() } })
        .then((r) => r.data),
    enabled: seatsOrg,
  });

  const { data: staffAttendance = [] } = useQuery({
    queryKey: ['staff', 'attendance', selectedDate],
    queryFn: () =>
      api.get('/staff/attendance', { params: { date: selectedDate } }).then((r) => r.data),
  });

  const { data: totalStaff } = useQuery({
    queryKey: ['staff', 'members', 'active-count'],
    queryFn: () =>
      api
        .get('/staff/members', { params: { limit: 1, status: 'active' } })
        .then((r) => r.data.total ?? 0),
  });

  const { data: pendingLeave } = useQuery({
    queryKey: ['staff', 'leave-requests', 'pending-summary'],
    queryFn: async () => {
      const { data } = await api.get('/staff/leave-requests', {
        params: { status: 'pending', limit: 100 },
      });
      // Oldest by fromDate (not createdAt — that's what "how long has this
      // been waiting" means to a principal), scanned client-side since the
      // route doesn't support that sort order and a school's pending queue
      // is small enough that fetching up to 100 is cheap.
      const oldest = (data.requests ?? []).reduce(
        (min, r) => (!min || new Date(r.fromDate) < new Date(min) ? r.fromDate : min),
        null
      );
      return { total: data.total ?? 0, oldest };
    },
  });

  const { data: feeSummary } = useQuery({
    queryKey: ['fee', 'collection-summary'],
    queryFn: () => api.get('/fee/collection-summary').then((r) => r.data),
  });

  const { data: gradesSummary } = useQuery({
    queryKey: ['academic', 'grades', 'summary'],
    queryFn: () => api.get('/academic/grades/summary').then((r) => r.data),
    enabled: showDefaulters,
  });

  const { data: trend = [] } = useQuery({
    queryKey: ['academic', 'attendance', 'trend', period],
    queryFn: () =>
      api
        .get('/academic/attendance/trend', { params: { days: period === '30d' ? 30 : 7 } })
        .then((r) => r.data),
    enabled: period !== 'year' && !seatsOrg,
  });

  const presentCount = studentAttendance.filter((r) =>
    ['present', 'late'].includes(r.status)
  ).length;
  const absentCount = studentAttendance.filter((r) => r.status === 'absent').length;
  const attendancePct = pct(presentCount, studentAttendance.length);

  const staffPresentCount = staffAttendance.filter((r) =>
    ['present', 'late'].includes(r.status)
  ).length;
  // Denominator is every active staff member, so unmarked staff count against the
  // figure instead of inflating it; fall back to marked records if the count failed.
  const staffTotal = totalStaff ?? staffAttendance.length;
  const staffPct = pct(staffPresentCount, staffTotal);

  const attentionItems = [
    ...(showDefaulters
      ? [
          {
            key: 'defaulters',
            count: feeSummary?.defaulterCount ?? 0,
            tone: 'bad',
            labelKey: 'dashboard.principal.defaultersLabel',
            meta: feeSummary
              ? t('dashboard.principal.defaultersMeta', {
                  amount: feeSummary.overdueTotal.toLocaleString('en-IN'),
                })
              : undefined,
            // A coaching or tuition center reads who owes what on Pending fees, which
            // lists cycle plans and one-off fees together (TICKET-013).
            onTap: () =>
              navigate(
                hasCoachingOrg(user?.orgType) && (user?.permissions ?? []).includes('fees:read')
                  ? '/fee/pending'
                  : '/dashboard/finance'
              ),
          },
        ]
      : []),
    {
      key: 'pendingLeave',
      count: pendingLeave?.total ?? 0,
      tone: 'warn',
      labelKey: 'dashboard.principal.pendingLeaveLabel',
      meta: pendingLeave?.oldest
        ? t('dashboard.principal.pendingLeaveMeta', {
            date: formatDate(pendingLeave.oldest),
          })
        : undefined,
      onTap: () => navigate('/dashboard/staff'),
    },
    seatsOrg
      ? {
          key: 'noShows',
          count: noShowData?.noShows.length ?? 0,
          tone: 'warn',
          labelKey: 'dashboard.principal.noShowsLabel',
          meta: t('dashboard.principal.noShowsMeta'),
          onTap: () => navigate('/academic/study-center-reports'),
        }
      : {
          key: 'absentToday',
          count: isToday ? absentCount : 0,
          tone: 'warn',
          labelKey: 'dashboard.principal.absentTodayLabel',
          meta: t('dashboard.principal.absentTodayMeta', { total: totalStudents }),
          onTap: () => navigate('/dashboard/academic'),
        },
  ];

  const trendPoints =
    period === '30d'
      ? trend.map((p, i) => ({ label: `W${i + 1}`, pct: p.presentPct }))
      : trend.map((p) => ({ label: String(new Date(p.date).getDate()), pct: p.presentPct }));
  const trendPcts = trend.map((p) => p.presentPct).filter((v) => v !== null);
  const trendHeadline =
    period === '30d'
      ? trendPcts.length
        ? `${Math.round((trendPcts.reduce((a, b) => a + b, 0) / trendPcts.length) * 10) / 10}%`
        : '—'
      : attendancePct !== null
        ? `${attendancePct}%`
        : '—';
  const trendSubline =
    period === '30d'
      ? t('dashboard.principal.trendRangeWeekly', { days: trend.length * 5 })
      : trendPcts.length
        ? t('dashboard.principal.trendRangeToday', {
            min: Math.min(...trendPcts),
            max: Math.max(...trendPcts),
          })
        : '';

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            {staffMe?.firstName
              ? t(`dashboard.principal.${greetingKey(new Date())}`, { name: staffMe.firstName })
              : t(`dashboard.principal.${greetingKey(new Date())}NoName`)}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t('dashboard.principal.subtitle', {
              school: tenant?.name ?? '',
              date: formatDate(selectedDate),
            })}
          </p>
        </div>
        <div className={seatsOrg ? 'hidden' : 'flex items-center gap-2'}>
          <Input
            type="date"
            value={selectedDate}
            max={todayParam()}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="w-auto"
          />
          {!isToday && (
            <Button variant="outline" size="sm" onClick={() => setSelectedDate(todayParam())}>
              {t('dashboard.principal.backToToday')}
            </Button>
          )}
        </div>
      </div>

      {!isToday && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300">
          {t('dashboard.principal.viewingPastDay')} — {t('dashboard.principal.liveQueueNote')}
        </div>
      )}

      <SetupChecklist />

      <AttentionStrip items={attentionItems} />

      <div>
        <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">
          {t('dashboard.principal.keyNumbers')}
        </p>
        <div className={`grid grid-cols-2 gap-3 lg:grid-cols-4`}>
          {seatsOrg ? (
            <>
              <KpiCard
                label={t('dashboard.principal.insideNow')}
                valueLabel={deskSummary ? String(deskSummary.insideNow) : '—'}
                meta={
                  deskSummary
                    ? t('dashboard.principal.insideNowMeta', { total: deskSummary.seatsActive })
                    : undefined
                }
                percent={pct(deskSummary?.insideNow, deskSummary?.seatsActive) ?? 0}
                tone="good"
                onTap={() => navigate('/desk')}
              />
              <KpiCard
                label={t('dashboard.principal.visitsToday')}
                valueLabel={deskSummary ? String(deskSummary.checkInsToday) : '—'}
                percent={0}
                tone="good"
                onTap={() => navigate('/academic/study-center-reports')}
              />
            </>
          ) : (
            <KpiCard
              label={t(
                isToday ? 'dashboard.principal.attendanceToday' : 'dashboard.principal.attendanceOn'
              )}
              valueLabel={attendancePct !== null ? `${attendancePct}%` : '—'}
              percent={attendancePct ?? 0}
              tone={tone(attendancePct)}
              onTap={() => navigate('/dashboard/academic')}
            />
          )}
          <KpiCard
            label={t('dashboard.principal.feeCollected')}
            valueLabel={feeSummary?.collectedPct != null ? `${feeSummary.collectedPct}%` : '—'}
            percent={feeSummary?.collectedPct ?? 0}
            tone={tone(feeSummary?.collectedPct)}
            onTap={() => navigate('/dashboard/finance')}
          />
          {showDefaulters && (
            <KpiCard
              label={t('dashboard.principal.avgScore')}
              valueLabel={
                gradesSummary?.classAverageScore != null
                  ? `${gradesSummary.classAverageScore}%`
                  : '—'
              }
              percent={gradesSummary?.classAverageScore ?? 0}
              tone={tone(gradesSummary?.classAverageScore)}
              onTap={() => navigate('/dashboard/academic')}
            />
          )}
          <KpiCard
            label={t('dashboard.principal.staffPresent')}
            valueLabel={staffPct !== null ? `${staffPct}%` : '—'}
            meta={
              staffTotal
                ? t('dashboard.principal.staffPresentMeta', {
                    present: staffPresentCount,
                    total: staffTotal,
                  })
                : undefined
            }
            percent={staffPct ?? 0}
            tone={tone(staffPct)}
            onTap={() => navigate('/dashboard/staff')}
          />
        </div>
      </div>

      {!seatsOrg && (
        <TrendChart
          period={period}
          onPeriodChange={setPeriod}
          points={trendPoints}
          headline={trendHeadline}
          subline={trendSubline}
          notEnoughHistory={period === 'year'}
        />
      )}
    </div>
  );
}

// A coaching or tuition center's registration number, under the dashboard title when saved.
function RegistrationNo() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const settings = useQuery({
    queryKey: ['tenant-settings'],
    queryFn: () => api.get('/tenant/settings').then((r) => r.data),
    enabled: hasCoachingOrg(user?.orgType) && user?.systemRole !== 'super_admin',
  });
  const registrationNo = settings.data?.centre?.registrationNo;
  if (!registrationNo) return null;
  return (
    <p data-testid="centre-registration-no" className="-mt-4 text-sm text-muted-foreground">
      {t('centre.registrationNoLabel', { no: registrationNo })}
    </p>
  );
}

export default function DashboardPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  // Desk staff at a study center work from the front desk, not a dashboard.
  if (landsOnDesk({ seats: hasSeats(user?.orgType), permissions: user?.permissions })) {
    return <Navigate to="/desk" replace />;
  }
  const isSuperAdmin = user?.systemRole === 'super_admin';
  const isStudentView = !isSuperAdmin && hasSelfScopedVisibility(user);
  const isPrincipalView = !isSuperAdmin && !isStudentView && hasSchoolWideVisibility(user);
  // A teacher holds attendance:write but not the fee, leave and grade reads that make a
  // principal, so they used to land on the school metadata card.
  const isTeacherView =
    !isSuperAdmin &&
    !isStudentView &&
    !isPrincipalView &&
    isModuleEnabled(user, 'academic') &&
    (user?.permissions ?? []).includes('attendance:write');

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('dashboard.title')}
        description={isSuperAdmin ? t('dashboard.systemOverview') : t('dashboard.overview')}
      />
      <RegistrationNo />
      {!isSuperAdmin && !isStudentView && <LeadFollowUpCard />}
      {isSuperAdmin ? (
        <SuperAdminDashboard />
      ) : isStudentView ? (
        <StudentDashboard />
      ) : isPrincipalView ? (
        <PrincipalDashboard />
      ) : isTeacherView ? (
        <TeacherDashboard />
      ) : (
        <TenantDashboard />
      )}
    </div>
  );
}
