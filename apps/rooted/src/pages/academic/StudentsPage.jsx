import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { hasSeats, hasAutoNumbers, hasOneTierBatches, hasCoachingOrg } from '@rooted/shared/utils';
import { useTranslation } from 'react-i18next';
import { ArrowRight } from 'lucide-react';
import api from '../../lib/api.js';
import { Button } from '../../components/ui/Button.jsx';
import { Input } from '../../components/ui/Input.jsx';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '../../components/ui/dialog.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { useClassSections } from '../../hooks/useClassSections.js';
import SearchField from '../../components/attendance/SearchField.jsx';
import ClassGrid from '../../components/students/ClassGrid.jsx';
import SetupGap from '../../components/academic/SetupGap.jsx';
import RosterInfiniteList from '../../components/students/RosterInfiniteList.jsx';
import CreateSectionDialog from '../../components/students/CreateSectionDialog.jsx';
import StudentExtraFields from '../../components/students/StudentExtraFields.jsx';
import { formFromStudent, studentPayload } from '../../components/students/studentForm.js';
import { useAuth } from '../../contexts/useAuth.js';
import { localDayString } from '../../utils/studyCenter.js';
import {
  cyclePrice,
  dayText,
  earliestStartDay,
  firstCycleCharge,
  overdueOnArrival,
} from '../../utils/feePlan.js';
import { formatCurrency } from '../../utils/intl.js';
import { noticeFromCreated } from '../../utils/studentAdded.js';
import { coachingBatchSubtitle } from '../../utils/coachingBatch.js';

const LAST_SECTION_KEY = 'students:lastSectionId';

const NEW_SECTION = '__new__';

function AddStudentModal({ open, onOpenChange, onAdded, sections, classes, canCreateSection }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const orgType = user?.orgType;
  const queryClient = useQueryClient();
  const [showCreateSection, setShowCreateSection] = useState(false);
  const [form, setForm] = useState(() => formFromStudent({}, orgType));
  const [error, setError] = useState('');
  // Study-center-only layout (fee structure on the form).
  const autoAdmission = hasSeats(orgType);
  // One tier (the batch) for study, coaching and tuition centers: "Batch", not "Section".
  const batchLabels = hasOneTierBatches(orgType);
  // Study, coaching and tuition centers number learners themselves; double-click
  // switches to typing.
  const autoNumber = hasAutoNumbers(orgType);
  const [overrideAdmission, setOverrideAdmission] = useState(false);
  const { data: nextAdmissionNo } = useQuery({
    queryKey: ['students', 'next-admission-no'],
    queryFn: () => api.get('/academic/students/next-admission-no').then((r) => r.data.admissionNo),
    enabled: autoNumber && open,
    staleTime: 0,
    gcTime: 0,
  });

  // Study, coaching and tuition centers pick one fee structure here (study-center plans
  // are sold at the desk instead). A role without fees:read gets a 403, so the field
  // simply does not show.
  const feeOnForm = autoAdmission || hasCoachingOrg(orgType);
  const { data: feeStructures = [] } = useQuery({
    queryKey: ['fee-structures', 'for-student-form'],
    queryFn: () => api.get('/fee/structures').then((r) => r.data),
    enabled: feeOnForm && open,
    retry: false,
  });
  const assignable = feeStructures.filter((s) => s.isActive !== false && !s.plan?.kind);
  const chosenStructure = assignable.find((s) => s._id === form.feeStructureId);
  // A learner who joins mid-cycle is billed for the days left: show that amount up front.
  const firstCycle = chosenStructure?.cycle
    ? firstCycleCharge({
        cycle: chosenStructure.cycle,
        price: cyclePrice(chosenStructure),
        startDay: form.feeStructureStartDate || localDayString(),
      })
    : null;
  const lateSince = overdueOnArrival(chosenStructure);

  const mutation = useMutation({
    mutationFn: (data) =>
      api
        .post('/academic/students', studentPayload(data, { mode: 'create', orgType }))
        .then((r) => r.data),
    onSuccess: (student) => {
      queryClient.invalidateQueries({ queryKey: ['students'] });
      onAdded(student);
      onOpenChange(false);
      setForm(formFromStudent({}, orgType));
      setOverrideAdmission(false);
      setError('');
    },
    onError: (err) => setError(err.response?.data?.error || t('academic.students.addFailed')),
  });

  function update(field) {
    return (e) => setForm((f) => ({ ...f, [field]: e.target.value }));
  }

  const selectCls =
    'h-9 w-full rounded-lg border border-input bg-transparent px-3 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('academic.students.addStudent')}</DialogTitle>
        </DialogHeader>
        <form
          id="add-student"
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate(form);
          }}
          className="grid grid-cols-1 gap-4 sm:grid-cols-2"
        >
          {autoNumber && !overrideAdmission ? (
            <div className="flex flex-col gap-1">
              <Input
                label={t('academic.students.admissionNo')}
                value={nextAdmissionNo ?? ''}
                readOnly
                onDoubleClick={() => {
                  setOverrideAdmission(true);
                  setForm((f) => ({ ...f, admissionNo: nextAdmissionNo ?? '' }));
                }}
                title={t('academic.students.admissionNoAutoHint')}
                className="cursor-pointer bg-muted/40"
              />
              <p className="text-xs text-muted-foreground">
                {t('academic.students.admissionNoAutoHint')}
              </p>
            </div>
          ) : (
            <Input
              label={t('academic.students.admissionNo')}
              value={form.admissionNo}
              onChange={update('admissionNo')}
              required
              autoFocus={overrideAdmission}
            />
          )}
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
              {batchLabels ? t('academic.students.batch') : t('academic.students.section')}
            </label>
            <select
              id="student-section"
              value={form.sectionId}
              onChange={(e) =>
                e.target.value === NEW_SECTION ? setShowCreateSection(true) : update('sectionId')(e)
              }
              className={selectCls}
            >
              <option value="">
                {batchLabels
                  ? t('academic.students.selectBatch')
                  : t('academic.students.selectSection')}
              </option>
              {sections.map((s) => (
                <option key={s._id} value={s._id}>
                  {s.label}
                </option>
              ))}
              {canCreateSection ? (
                <option value={NEW_SECTION}>
                  {batchLabels
                    ? t('academic.students.newBatchOption')
                    : t('academic.students.newSectionOption')}
                </option>
              ) : (
                <option disabled>
                  {batchLabels
                    ? t('academic.students.askAdminCreateBatch')
                    : t('academic.students.askAdminCreateSection')}
                </option>
              )}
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
          <div className="flex flex-col gap-1 sm:col-span-2">
            <Input
              id="student-email"
              type="email"
              label={t('academic.studentForm.studentEmail')}
              value={form.email}
              onChange={update('email')}
            />
            <p className="text-xs text-muted-foreground">{t('academic.studentForm.emailHint')}</p>
          </div>
          {assignable.length > 0 && (
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <label htmlFor="student-fee-structure" className="text-sm font-medium">
                {t('academic.students.feeStructure')}
              </label>
              <select
                id="student-fee-structure"
                value={form.feeStructureId}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    feeStructureId: e.target.value,
                    feeStructureStartDate: '',
                  }))
                }
                className={selectCls}
              >
                <option value="">{t('academic.students.feeStructureNone')}</option>
                {assignable.map((s) => (
                  <option key={s._id} value={s._id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {chosenStructure?.cycle && (
            <div className="flex flex-col gap-1 sm:col-span-2">
              <Input
                id="student-fee-start"
                type="date"
                label={t('studyCenter.plan.billing.startDate')}
                value={form.feeStructureStartDate || localDayString()}
                min={earliestStartDay()}
                onChange={update('feeStructureStartDate')}
              />
              <p className="text-xs text-muted-foreground">
                {t('studyCenter.plan.billing.startHint')}
              </p>
              {firstCycle && (
                <p className="text-xs font-medium" data-testid="first-cycle-note">
                  {t('academic.students.firstCycleNote', {
                    charge: formatCurrency(firstCycle.charge),
                    days: firstCycle.activeDays,
                    total: firstCycle.daysInCycle,
                    price: formatCurrency(cyclePrice(chosenStructure)),
                  })}
                </p>
              )}
            </div>
          )}
          {lateSince && (
            <p
              className="text-xs text-amber-700 dark:text-amber-400 sm:col-span-2"
              role="status"
              data-testid="late-fee-warning"
            >
              {t('academic.students.lateFeeWarning', { date: dayText(lateSince) })}
            </p>
          )}
          <StudentExtraFields form={form} setForm={setForm} orgType={orgType} />
          {error && <p className="text-sm text-destructive sm:col-span-2">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="add-student" disabled={mutation.isPending}>
            {mutation.isPending ? t('common.saving') : t('academic.students.addStudent')}
          </Button>
        </DialogFooter>
        {/* Sibling of the <form>, not a child: React events bubble through portals. */}
        {showCreateSection && (
          <CreateSectionDialog
            open
            onOpenChange={setShowCreateSection}
            classes={classes}
            onCreated={(s) => setForm((f) => ({ ...f, sectionId: s._id }))}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ImportResultModal({ open, onOpenChange, result }) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('academic.students.importResultsTitle')}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <p className="text-sm text-emerald-600 dark:text-emerald-400">
            {t('academic.students.createdCount', { count: result?.created ?? 0 })}
          </p>
          <p className="text-sm text-amber-600 dark:text-amber-400">
            {t('academic.students.skippedDuplicateCount', { count: result?.skipped ?? 0 })}
          </p>
          <p className="text-sm text-destructive">
            {t('academic.students.errorsCount', { count: result?.errors?.length ?? 0 })}
          </p>
          {result?.errors?.length > 0 && (
            <div className="mt-2 max-h-40 overflow-y-auto rounded border border-destructive/30 p-2 text-xs text-destructive">
              {result.errors.map((e, i) => (
                <p key={i}>
                  {e.reason} — {JSON.stringify(e.row)}
                </p>
              ))}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>{t('common.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function StudentsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const canCreateSection = (user?.permissions ?? []).includes('tenant:admin');
  const [showAdd, setShowAdd] = useState(false);

  // A student just added is opened straight away: that page is where everything about
  // them is managed, and it says how their login and fee went.
  const openAdded = (student) =>
    navigate(`/academic/students/${student._id}`, {
      state: { justAdded: noticeFromCreated(student) },
    });
  const [addSectionFor, setAddSectionFor] = useState(null); // classId | null
  const [importResult, setImportResult] = useState(null);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const fileRef = useRef(null);

  // Class drill-down state (replaces the 40-option section <select>). The
  // initial section prefers an explicit ?sectionId= (Playwright/deep-links),
  // falling back to the last section this device viewed — "pre-opened next
  // visit" per the spec's Definition of Done.
  const [drillSectionId, setDrillSectionId] = useState(() => {
    try {
      return searchParams.get('sectionId') || localStorage.getItem(LAST_SECTION_KEY) || null;
    } catch {
      return searchParams.get('sectionId') || null;
    }
  });
  const [drillClassId, setDrillClassId] = useState(null);
  const [lastUsedSectionId, setLastUsedSectionId] = useState(drillSectionId);

  const { classes, sections, isLoading: classesLoading } = useClassSections();
  const sectionsById = Object.fromEntries(sections.map((s) => [s._id, s]));

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Resolve which class owns the initially-restored section, once classes load
  // — but only once. Without initialResolvedRef, this effect re-fires any time
  // a user later collapses a class manually (drillClassId -> null) while a
  // section is still selected, silently re-expanding the class they just
  // closed — it can't tell "still resolving on load" from "user just closed
  // this on purpose".
  const initialResolvedRef = useRef(false);
  useEffect(() => {
    if (initialResolvedRef.current) return;
    if (!drillSectionId || drillClassId || classes.length === 0) return;
    const owner = classes.find((c) => (c.sections || []).some((s) => s._id === drillSectionId));
    if (owner) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional one-time resync once class data (an external source) finishes loading
      setDrillClassId(owner._id);
      initialResolvedRef.current = true;
    }
  }, [drillSectionId, drillClassId, classes]);

  useEffect(() => {
    if (!drillSectionId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional resync: mirror the active selection into the persisted "last used" bookmark
    setLastUsedSectionId(drillSectionId);
    try {
      localStorage.setItem(LAST_SECTION_KEY, drillSectionId);
    } catch {
      // localStorage unavailable (private mode, etc.) — remembering across
      // visits is a nicety, not a hard requirement, so fail silently.
    }
  }, [drillSectionId]);

  const importMutation = useMutation({
    mutationFn: (file) => {
      const fd = new FormData();
      fd.append('file', file);
      return api
        .post('/academic/students/import', fd, {
          headers: { 'Content-Type': 'multipart/form-data' },
        })
        .then((r) => r.data);
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['students'] });
      setImportResult(result);
    },
  });

  const [loginsMessage, setLoginsMessage] = useState('');
  const sendLogins = useMutation({
    mutationFn: () => api.post('/academic/students/send-logins').then((r) => r.data),
    onSuccess: ({ sent }) => {
      queryClient.invalidateQueries({ queryKey: ['students'] });
      setLoginsMessage(t('academic.students.loginsSent', { count: sent }));
    },
    onError: () => setLoginsMessage(t('academic.students.loginsSendFailed')),
  });

  function handleExpandClass(classId) {
    initialResolvedRef.current = true;
    const opening = classId !== drillClassId;
    setDrillClassId(opening ? classId : null);
    if (opening) {
      const ownerClassId = drillSectionId ? sectionsById[drillSectionId]?.classId : null;
      if (ownerClassId !== classId) {
        setDrillSectionId(null);
      }
    }
  }

  function jumpToLastUsed() {
    const sec = sectionsById[lastUsedSectionId];
    if (!sec) return;
    initialResolvedRef.current = true;
    setDrillClassId(sec.classId ?? null);
    setDrillSectionId(sec._id);
  }

  const lastUsedSection = lastUsedSectionId ? sectionsById[lastUsedSectionId] : null;
  const showRecentlyUsed = Boolean(
    !search && lastUsedSection && lastUsedSectionId !== drillSectionId
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('academic.students.title')}
        description={t('academic.students.description')}
        action={
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => fileRef.current?.click()}
              disabled={importMutation.isPending}
            >
              {importMutation.isPending
                ? t('academic.students.importing')
                : t('academic.students.importCsv')}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".csv"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.[0]) importMutation.mutate(e.target.files[0]);
                e.target.value = '';
              }}
            />
            <Button
              variant="outline"
              onClick={() => sendLogins.mutate()}
              disabled={sendLogins.isPending}
            >
              {t('academic.students.sendLogins')}
            </Button>
            <Button onClick={() => setShowAdd(true)}>{t('academic.students.addStudent')}</Button>
          </div>
        }
      />
      {loginsMessage && (
        <p role="status" className="text-sm text-muted-foreground">
          {loginsMessage}
        </p>
      )}

      <SearchField value={searchInput} onChange={setSearchInput} />

      {search ? (
        <RosterInfiniteList search={search} />
      ) : (
        <div className="flex flex-col gap-4">
          {!classesLoading && classes.length === 0 && <SetupGap gap="sections" />}
          {showRecentlyUsed && (
            <button
              type="button"
              onClick={jumpToLastUsed}
              className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-left transition-colors hover:bg-muted"
            >
              <div>
                <p className="text-xs font-medium text-muted-foreground">
                  {t('academic.students.recentlyUsed')}
                </p>
                <p className="text-sm font-medium">{lastUsedSection.label}</p>
              </div>
              <ArrowRight size={16} className="shrink-0 text-muted-foreground" />
            </button>
          )}

          <ClassGrid
            classes={classes}
            expandedId={drillClassId}
            onExpand={handleExpandClass}
            activeSectionId={drillSectionId}
            onSelectSection={setDrillSectionId}
            canCreateSection={canCreateSection}
            onAddSection={setAddSectionFor}
            singleTier={hasOneTierBatches(user?.orgType)}
            batchSubtitle={hasSeats(user?.orgType) ? undefined : coachingBatchSubtitle}
          />
        </div>
      )}

      <AddStudentModal
        open={showAdd}
        onOpenChange={setShowAdd}
        onAdded={openAdded}
        sections={sections}
        classes={classes}
        canCreateSection={canCreateSection}
      />
      {addSectionFor && (
        <CreateSectionDialog
          open
          onOpenChange={(v) => !v && setAddSectionFor(null)}
          classes={classes}
          classId={addSectionFor}
          onCreated={(s) => setDrillSectionId(s._id)}
        />
      )}
      <ImportResultModal
        open={Boolean(importResult)}
        onOpenChange={(v) => !v && setImportResult(null)}
        result={importResult}
      />
    </div>
  );
}
