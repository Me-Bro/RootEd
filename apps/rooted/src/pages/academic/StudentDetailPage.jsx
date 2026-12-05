import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { hasSeats } from '@rooted/shared/utils';
import { DOCUMENT_KINDS } from '@rooted/shared/schemas';
import StudentSeatsPanel from '../../components/study/StudentSeatsPanel.jsx';
import StudentFeeStructurePanel from '../../components/students/StudentFeeStructurePanel.jsx';
import ExitRefundDialog from '../../components/fee/ExitRefundDialog.jsx';
import MissedLecturesCard from '../../components/sessions/MissedLecturesCard.jsx';
import ParentAlertsToggle from '../../components/alerts/ParentAlertsToggle.jsx';
import { hasCoachingOrg } from '@rooted/shared/utils';
import { useCentreProfile } from '../../hooks/useCentreProfile.js';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import { Avatar, AvatarImage, AvatarFallback } from '../../components/ui/avatar.jsx';
import { Badge } from '../../components/ui/Badge.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Input } from '../../components/ui/Input.jsx';
import { LoginBadge } from '../../components/ui/LoginBadge.jsx';
import StudyCenterStudentTabs from '../../components/study/StudyCenterStudentTabs.jsx';
import StudentAddedNotice from '../../components/students/StudentAddedNotice.jsx';
import SectionTeachersCard from '../../components/academic/SectionTeachersCard.jsx';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '../../components/ui/dialog.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { DataTable, TableRow, TableCell } from '../../components/ui/DataTable.jsx';
import { useClassSections } from '../../hooks/useClassSections.js';
import { studentLoginState } from '../../utils/loginState.js';
import { collapseLectureDays } from '../../utils/studentHome.js';
import StudentExtraFields from '../../components/students/StudentExtraFields.jsx';
import StudentProfileDetails from '../../components/students/StudentProfileDetails.jsx';
import { formFromStudent, studentPayload } from '../../components/students/studentForm.js';
import { formatCurrency, formatDate } from '../../utils/intl.js';
import { statusTransitions } from '../../utils/feePlan.js';
import { studentBack } from '../../utils/studentLink.js';

const selectCls =
  'h-9 w-full rounded-lg border border-input bg-transparent px-3 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

function statusVariant(status) {
  if (status === 'active') return 'success';
  if (status === 'graduated') return 'default';
  if (status === 'withdrawn') return 'danger';
  return 'default';
}

function EditStudentModal({ open, onOpenChange, student, sections }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const orgType = user?.orgType;
  const queryClient = useQueryClient();
  const [form, setForm] = useState(() => formFromStudent(student, orgType));
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: (data) =>
      api
        .patch(
          `/academic/students/${student._id}`,
          studentPayload(data, { mode: 'update', orgType })
        )
        .then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['student', student._id] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      onOpenChange(false);
      setError('');
    },
    onError: (err) =>
      setError(err.response?.data?.error || t('academic.studentDetail.updateFailed')),
  });

  function update(field) {
    return (e) => setForm((f) => ({ ...f, [field]: e.target.value }));
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('academic.studentDetail.editModalTitle')}</DialogTitle>
        </DialogHeader>
        <form
          id="edit-student"
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate(form);
          }}
          className="grid grid-cols-1 gap-4 sm:grid-cols-2"
        >
          <Input
            label={t('academic.students.firstName')}
            value={form.firstName}
            onChange={update('firstName')}
            required
          />
          <Input
            label={t('academic.students.lastName')}
            value={form.lastName}
            onChange={update('lastName')}
            required
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="student-section" className="text-sm font-medium">
              {t('academic.students.section')}
            </label>
            <select
              id="student-section"
              value={form.sectionId}
              onChange={update('sectionId')}
              className={selectCls}
            >
              <option value="">{t('academic.students.selectSection')}</option>
              {sections.map((s) => (
                <option key={s._id} value={s._id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
          <Input
            label={t('academic.students.dateOfBirth')}
            type="date"
            value={form.dateOfBirth}
            onChange={update('dateOfBirth')}
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="student-gender" className="text-sm font-medium">
              {t('academic.students.gender')}
            </label>
            <select
              id="student-gender"
              value={form.gender}
              onChange={update('gender')}
              className={selectCls}
            >
              <option value="">{t('academic.students.selectPlaceholder')}</option>
              <option value="male">{t('academic.students.male')}</option>
              <option value="female">{t('academic.students.female')}</option>
              <option value="other">{t('academic.students.other')}</option>
            </select>
          </div>

          <StudentExtraFields form={form} setForm={setForm} orgType={orgType} student={student} />

          {error && <p className="text-sm text-destructive sm:col-span-2">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="edit-student" disabled={mutation.isPending}>
            {mutation.isPending ? t('common.saving') : t('academic.studentDetail.saveChanges')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StatusChangeDialog({ open, onOpenChange, studentId, targetStatus, labelKey }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      api
        .patch(`/academic/students/${studentId}`, {
          status: targetStatus,
          // A reason belongs to leaving, not to coming back.
          ...(targetStatus !== 'active' && reason.trim() ? { statusReason: reason.trim() } : {}),
        })
        .then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['student', studentId] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      onOpenChange(false);
      setError('');
    },
    onError: (err) =>
      setError(err.response?.data?.error || t('academic.studentDetail.updateStatusFailed')),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t(labelKey)}?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {t('academic.studentDetail.statusChangeDescription')} <strong>{targetStatus}</strong>.
        </p>
        {targetStatus !== 'active' && (
          <Input
            id="status-reason"
            label={t('academic.studentForm.statusReason')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={200}
          />
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending ? t('common.saving') : t('common.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AttendanceSummary({ studentId }) {
  const { t } = useTranslation();
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['student-attendance', studentId],
    queryFn: () => api.get(`/academic/attendance?entityId=${studentId}`).then((r) => r.data),
  });
  // A day counts once even when a coaching learner has a row per lecture.
  const records = collapseLectureDays(rows).sort((a, b) => new Date(b.date) - new Date(a.date));

  if (isLoading)
    return (
      <p className="text-sm text-muted-foreground">
        {t('academic.studentDetail.loadingAttendance')}
      </p>
    );

  const total = records.length;
  const present = records.filter((r) => r.status === 'present' || r.status === 'late').length;
  const pct = total > 0 ? Math.round((present / total) * 100) : null;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">
        {pct === null
          ? t('academic.studentDetail.noAttendanceRecords')
          : t('academic.studentDetail.presentDaysSummary', { pct, present, total })}
      </p>
      {records.slice(0, 5).map((r) => (
        <div key={r._id} className="flex justify-between text-sm text-muted-foreground">
          <span>{formatDate(r.date)}</span>
          <Badge variant={r.status === 'present' ? 'success' : 'danger'}>{r.status}</Badge>
        </div>
      ))}
    </div>
  );
}

function GradesSummary({ studentId }) {
  const { t } = useTranslation();
  const { data: grades = [], isLoading } = useQuery({
    queryKey: ['student-grades', studentId],
    queryFn: () => api.get(`/academic/grades?studentId=${studentId}`).then((r) => r.data),
  });

  if (isLoading)
    return (
      <p className="text-sm text-muted-foreground">{t('academic.studentDetail.loadingGrades')}</p>
    );
  if (grades.length === 0)
    return (
      <p className="text-sm text-muted-foreground">{t('academic.studentDetail.noGradesYet')}</p>
    );

  return (
    <DataTable
      headers={[
        t('common.subject'),
        t('academic.studentDetail.columnAssessment'),
        t('academic.studentDetail.columnScore'),
        t('academic.studentDetail.columnGrade'),
      ]}
    >
      {grades.map((g) => (
        <TableRow key={g._id}>
          <TableCell className="px-4 py-2">{g.subjectId?.name ?? '—'}</TableCell>
          <TableCell className="px-4 py-2 capitalize">{g.assessmentType ?? 'final'}</TableCell>
          <TableCell className="px-4 py-2">{g.score}</TableCell>
          <TableCell className="px-4 py-2">{g.letterGrade}</TableCell>
        </TableRow>
      ))}
    </DataTable>
  );
}

function FeeSummary({ studentId }) {
  const { t } = useTranslation();
  const { data: assignments = [], isLoading: loadingAssignments } = useQuery({
    queryKey: ['student-fee-assignments', studentId],
    queryFn: () => api.get(`/fee/assignments?studentId=${studentId}`).then((r) => r.data),
  });
  if (loadingAssignments)
    return (
      <p className="text-sm text-muted-foreground">{t('academic.studentDetail.loadingFees')}</p>
    );

  // Refunds excluded and late fees included by the server; a waived fee owes nothing.
  const totalPaid = assignments.reduce((sum, a) => sum + a.paidAmount, 0);
  const balance = assignments.reduce((sum, a) => sum + a.balanceDue, 0);
  const totalDue = totalPaid + balance;

  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>{t('academic.studentDetail.totalDue', { amount: formatCurrency(totalDue) })}</p>
      <p>{t('academic.studentDetail.totalPaid', { amount: formatCurrency(totalPaid) })}</p>
      <p className={balance > 0 ? 'text-destructive font-medium' : 'text-emerald-600'}>
        {t('academic.studentDetail.balance', { amount: formatCurrency(balance) })}
      </p>
    </div>
  );
}

function PhotoPanel({ student, canWrite }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const fileRef = useRef(null);
  const [error, setError] = useState('');

  const { data: photo } = useQuery({
    queryKey: ['student-photo', student._id],
    // Most students have no photo, and the endpoint 404s when photoKey is
    // unset — so asking unconditionally meant a pointless request and a
    // console 404 on nearly every student view. The document already says
    // whether there is one.
    enabled: Boolean(student.photoKey),
    queryFn: () =>
      api
        .get(`/academic/students/${student._id}/photo`)
        .then((r) => r.data)
        .catch((err) => {
          if (err.response?.status === 404) return null;
          throw err;
        }),
  });

  const uploadMutation = useMutation({
    mutationFn: (file) => {
      const fd = new FormData();
      fd.append('file', file);
      return api
        .post(`/academic/students/${student._id}/photo`, fd, {
          headers: { 'Content-Type': 'multipart/form-data' },
        })
        .then((r) => r.data);
    },
    onSuccess: () => {
      // The student document carries photoKey, which now gates the photo
      // query — refetch it too, or the freshly uploaded photo never loads.
      queryClient.invalidateQueries({ queryKey: ['student', student._id] });
      queryClient.invalidateQueries({ queryKey: ['student-photo', student._id] });
      setError('');
    },
    onError: (err) =>
      setError(err.response?.data?.error || t('academic.studentDetail.photoUploadFailed')),
  });

  const initials = `${student.firstName?.[0] ?? ''}${student.lastName?.[0] ?? ''}`.toUpperCase();

  return (
    <div className="flex items-center gap-4">
      <Avatar size="lg">
        {photo?.url && (
          <AvatarImage src={photo.url} alt={`${student.firstName} ${student.lastName}`} />
        )}
        <AvatarFallback>{initials}</AvatarFallback>
      </Avatar>
      {canWrite && (
        <div className="flex flex-col gap-1">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.[0]) uploadMutation.mutate(e.target.files[0]);
              e.target.value = '';
            }}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => fileRef.current?.click()}
            disabled={uploadMutation.isPending}
          >
            {uploadMutation.isPending
              ? t('academic.studentDetail.uploading')
              : photo?.url
                ? t('academic.studentDetail.changePhoto')
                : t('academic.studentDetail.uploadPhoto')}
          </Button>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
      )}
    </div>
  );
}

function DocumentsPanel({ student, canWrite }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const fileRef = useRef(null);
  const [error, setError] = useState('');
  const [kind, setKind] = useState('other');

  const uploadMutation = useMutation({
    mutationFn: (file) => {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('name', file.name);
      fd.append('kind', kind);
      return api
        .post(`/academic/students/${student._id}/documents`, fd, {
          headers: { 'Content-Type': 'multipart/form-data' },
        })
        .then((r) => r.data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['student', student._id] });
      setError('');
    },
    onError: (err) =>
      setError(err.response?.data?.error || t('academic.studentDetail.uploadFailed')),
  });

  async function download(index) {
    setError('');
    try {
      const { data } = await api.get(
        `/academic/students/${student._id}/documents/${index}/download`
      );
      window.open(data.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(err.response?.data?.error || t('academic.studentDetail.downloadLinkFailed'));
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {student.documents?.length > 0 ? (
        student.documents.map((doc, i) => (
          <div key={i} className="flex items-center justify-between text-sm">
            <span>
              {doc.name}
              {doc.kind && doc.kind !== 'other' && (
                <span className="ml-2 text-xs text-muted-foreground">
                  {t(`academic.studentForm.documentKinds.${doc.kind}`)}
                </span>
              )}
            </span>
            <Button variant="outline" size="sm" onClick={() => download(i)}>
              {t('academic.studentDetail.download')}
            </Button>
          </div>
        ))
      ) : (
        <p className="text-sm text-muted-foreground">{t('academic.studentDetail.noDocuments')}</p>
      )}
      {canWrite && (
        <>
          <select
            aria-label={t('academic.studentForm.documentType')}
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            className={`${selectCls} mt-1 self-start sm:w-auto`}
          >
            {DOCUMENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`academic.studentForm.documentKinds.${k}`)}
              </option>
            ))}
          </select>
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.[0]) uploadMutation.mutate(e.target.files[0]);
              e.target.value = '';
            }}
          />
          <Button
            variant="outline"
            size="sm"
            className="self-start mt-1"
            onClick={() => fileRef.current?.click()}
            disabled={uploadMutation.isPending}
          >
            {uploadMutation.isPending
              ? t('academic.studentDetail.uploading')
              : t('academic.studentDetail.uploadDocument')}
          </Button>
        </>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

function LoginPanel({ student }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const state = studentLoginState(student.account);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['student', student._id] });
    queryClient.invalidateQueries({ queryKey: ['students'] });
  };
  const failed = (err) =>
    setError(err.response?.data?.error || t('academic.studentDetail.loginFailed'));

  const give = useMutation({
    mutationFn: () => api.post(`/academic/students/${student._id}/account`, { email }),
    onSuccess: () => {
      setAsking(false);
      setError('');
      setMessage(t('academic.studentDetail.loginSent', { email }));
      setEmail('');
      refresh();
    },
    onError: failed,
  });
  const resend = useMutation({
    mutationFn: () => api.post(`/academic/students/${student._id}/account/resend`),
    onSuccess: () => {
      setError('');
      setMessage(t('academic.studentDetail.linkResent'));
    },
    onError: failed,
  });

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <LoginBadge state={state} />
        {student.account?.email && (
          <span className="text-sm text-muted-foreground">{student.account.email}</span>
        )}
        {state === 'pending' && (
          <Button
            variant="outline"
            size="sm"
            disabled={resend.isPending}
            onClick={() => resend.mutate()}
          >
            {student.account?.claimEmailSentAt
              ? t('academic.studentDetail.resendLink')
              : t('academic.studentDetail.sendLink')}
          </Button>
        )}
        {state === 'none' && !asking && (
          <Button variant="outline" size="sm" onClick={() => setAsking(true)}>
            {t('academic.studentDetail.giveLogin')}
          </Button>
        )}
      </div>
      {state === 'none' && !asking && (
        <p className="text-xs text-muted-foreground">{t('academic.studentDetail.loginHint')}</p>
      )}
      {state === 'none' && asking && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            give.mutate();
          }}
        >
          <Input
            type="email"
            required
            label={t('academic.studentDetail.loginEmail')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={give.isPending}>
            {t('academic.studentDetail.sendLink')}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>
            {t('common.cancel')}
          </Button>
        </form>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

export default function StudentDetailPage() {
  const { t } = useTranslation();
  const { id } = useParams();
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const [showEdit, setShowEdit] = useState(false);
  const [statusTarget, setStatusTarget] = useState(null);
  const [showExit, setShowExit] = useState(false);
  const { has: centreHas } = useCentreProfile();
  const { sections } = useClassSections();

  // Arriving from "Add student" carries a notice about the new student's login and fee.
  // It is kept here and cleared from the history entry, so a reload does not repeat it.
  const location = useLocation();
  const navigate = useNavigate();
  const [addedNotice, setAddedNotice] = useState(() => location.state?.justAdded ?? null);
  useEffect(() => {
    if (location.state?.justAdded) {
      // Only the notice is dropped; `from` (where the back link returns to) stays.
      const rest = { ...location.state };
      delete rest.justAdded;
      navigate(`${location.pathname}${location.search}`, {
        replace: true,
        state: Object.keys(rest).length ? rest : null,
      });
    }
  }, [location, navigate]);
  const back = studentBack(location.state, {
    path: '/academic/students',
    labelKey: 'academic.studentDetail.backToList',
  });

  const {
    data: student,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['student', id],
    queryFn: () => api.get(`/academic/students/${id}`).then((r) => r.data),
  });

  const sectionMap = Object.fromEntries(sections.map((s) => [s._id, s.label]));
  const canWrite = permissions.includes('students:write');

  if (isLoading)
    return <p className="text-muted-foreground">{t('academic.studentDetail.loadingStudent')}</p>;
  if (error || !student)
    return <p className="text-destructive">{t('academic.studentDetail.loadFailed')}</p>;

  // A study center's learner is active or withdrawn: nobody graduates from one.
  const seats = hasSeats(user?.orgType);
  const transitions = statusTransitions(student.status, seats);

  // Everything about the learner that is not a tab of its own.
  const overview = (
    <>
      <StudentProfileDetails student={student} orgType={user?.orgType} canWrite={canWrite} />

      <div className="grid gap-6 sm:grid-cols-2">
        {!seats && permissions.includes('attendance:read') && (
          <div className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-sm font-semibold">
              {t('academic.studentDetail.attendanceHeading')}
            </h2>
            <AttendanceSummary studentId={id} />
          </div>
        )}
        {hasCoachingOrg(user?.orgType) && permissions.includes('attendance:read') && (
          <div className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-sm font-semibold">{t('academic.sessions.missed.heading')}</h2>
            <MissedLecturesCard studentId={id} />
          </div>
        )}
        {hasCoachingOrg(user?.orgType) && (
          <div className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-sm font-semibold">
              {t('academic.studentDetail.parentAlerts.heading')}
            </h2>
            <ParentAlertsToggle student={student} canWrite={canWrite} />
          </div>
        )}
        {!seats && permissions.includes('grades:read') && (
          <div className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-sm font-semibold">
              {t('academic.studentDetail.gradesHeading')}
            </h2>
            <GradesSummary studentId={id} />
          </div>
        )}
        {!seats && permissions.includes('fees:read') && (
          <div className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-sm font-semibold">
              {t('academic.studentDetail.feesHeading')}
            </h2>
            <FeeSummary studentId={id} />
            {centreHas('cycleBilling') && (
              <div className="mt-4 border-t border-border pt-4">
                <StudentFeeStructurePanel
                  studentId={id}
                  canWrite={permissions.includes('fees:write')}
                />
              </div>
            )}
            {centreHas('refunds') && student.status === 'active' && (
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                data-testid="exit-refund-open"
                onClick={() => setShowExit(true)}
              >
                {t('fee.exitRefund.action')}
              </Button>
            )}
          </div>
        )}
        {canWrite && (
          <div className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-sm font-semibold">
              {t('academic.studentDetail.loginHeading')}
            </h2>
            <LoginPanel student={student} />
          </div>
        )}
        {seats && student.kind !== 'walk_in' && (
          <div className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-sm font-semibold">{t('studyCenter.studentSeats.heading')}</h2>
            <StudentSeatsPanel
              studentId={id}
              canWrite={canWrite}
              active={student.status === 'active'}
            />
          </div>
        )}
        {student.sectionId && !seats && (
          <div className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-sm font-semibold">
              {t('academic.studentDetail.subjectsHeading')}
            </h2>
            <SectionTeachersCard sectionId={student.sectionId} />
          </div>
        )}
        <div className="rounded-lg border border-border p-4">
          <h2 className="mb-3 text-sm font-semibold">
            {t('academic.studentDetail.documentsHeading')}
          </h2>
          <DocumentsPanel student={student} canWrite={canWrite} />
        </div>
      </div>
    </>
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={`${student.firstName} ${student.lastName}`}
        description={student.admissionNo}
        backTo={back.to}
        backLabel={t(back.labelKey)}
        action={
          canWrite && (
            <Button className="w-full sm:w-auto" onClick={() => setShowEdit(true)}>
              {t('common.edit')}
            </Button>
          )
        }
      />

      {addedNotice?.studentId === id && (
        <StudentAddedNotice notice={addedNotice} onDismiss={() => setAddedNotice(null)} />
      )}

      <PhotoPanel student={student} canWrite={canWrite} />

      <div className="flex flex-wrap items-center gap-3">
        <Badge variant={statusVariant(student.status)}>{student.status}</Badge>
        <span className="text-sm text-muted-foreground">
          {t('academic.studentDetail.sectionLabel', {
            section: sectionMap[student.sectionId] ?? '—',
          })}
        </span>
        {canWrite &&
          transitions.map((transition) => (
            <Button
              key={transition.to}
              variant="outline"
              size="sm"
              onClick={() => setStatusTarget(transition)}
            >
              {t(transition.labelKey)}
            </Button>
          ))}
      </div>

      {(student.statusReason || (student.status !== 'active' && student.statusChangedAt)) && (
        <p className="text-sm text-muted-foreground">
          {student.statusChangedAt &&
            t('academic.studentForm.statusSince', {
              status: student.status,
              date: formatDate(student.statusChangedAt),
            })}
          {student.statusReason &&
            ` ${t('academic.studentForm.statusReasonShown', { reason: student.statusReason })}`}
        </p>
      )}

      {seats ? (
        <StudyCenterStudentTabs
          studentId={id}
          student={student}
          permissions={permissions}
          overview={overview}
        />
      ) : (
        overview
      )}

      {showEdit && (
        <EditStudentModal
          open={showEdit}
          onOpenChange={setShowEdit}
          student={student}
          sections={sections}
        />
      )}
      {showExit && (
        <ExitRefundDialog
          open={showExit}
          onOpenChange={setShowExit}
          studentId={id}
          canConfirm={permissions.includes('fees:write')}
        />
      )}
      {statusTarget && (
        <StatusChangeDialog
          open={Boolean(statusTarget)}
          onOpenChange={(v) => !v && setStatusTarget(null)}
          studentId={id}
          targetStatus={statusTarget.to}
          labelKey={statusTarget.labelKey}
        />
      )}
    </div>
  );
}
