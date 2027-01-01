import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '@/lib/api.js';
import { useAuth } from '@/contexts/useAuth.js';
import { hasPermission } from '@/lib/access.js';
import { fullName, localToday } from '@/lib/format.js';
import { cn } from '@/lib/utils';
import { useBatch } from '@/hooks/useBatch.js';
import { useUnsavedGuard } from '@/hooks/useUnsavedGuard.js';
import { BatchGate, BatchPicker } from '@/components/BatchPicker.jsx';
import { PageHeader } from '@/components/ui/PageHeader.jsx';
import { Button } from '@/components/ui/Button.jsx';
import { Input } from '@/components/ui/Input.jsx';
import { Card, CardContent } from '@/components/ui/Card.jsx';
import { EmptyState, ErrorNote, ListSkeleton } from '@/components/ui/Feedback.jsx';

const STATUSES = ['present', 'absent', 'late', 'excused'];
const CHECKED = {
  present: 'has-checked:border-success has-checked:bg-success/15 has-checked:text-success',
  absent:
    'has-checked:border-destructive has-checked:bg-destructive/10 has-checked:text-destructive',
  late: 'has-checked:border-warning has-checked:bg-warning/15 has-checked:text-warning',
  excused: 'has-checked:border-primary has-checked:bg-primary/10 has-checked:text-primary',
};

/** One student's four choices: native radios, drawn as buttons large enough for a thumb. */
function StudentRow({ student, value, disabled, note, onPick }) {
  const { t } = useTranslation();
  return (
    <li
      data-testid={`attendance-${student.admissionNo}`}
      className="flex flex-col gap-2 border-b border-border py-3 last:border-0 sm:flex-row sm:items-center sm:justify-between"
    >
      <div>
        <p className="font-medium">{fullName(student)}</p>
        <p className="text-xs text-muted-foreground">{student.admissionNo}</p>
        {note && <p className="text-xs text-warning">{note}</p>}
      </div>
      <fieldset disabled={disabled} className="grid grid-cols-4 gap-1.5 sm:w-96">
        <legend className="sr-only">{fullName(student)}</legend>
        {STATUSES.map((status) => (
          <label
            key={status}
            className={cn(
              'flex min-h-11 cursor-pointer items-center justify-center rounded-lg border border-input px-1 text-center text-xs font-medium focus-within:ring-2 focus-within:ring-ring has-disabled:cursor-not-allowed',
              CHECKED[status]
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={`attendance-${student._id}`}
              checked={value === status}
              onChange={() => onPick(status)}
            />
            {t(`attendance.status.${status}`)}
          </label>
        ))}
      </fieldset>
    </li>
  );
}

/** The roll for one batch and day. Keyed by both, so a change of either starts clean. */
function Roll({ sectionId, date, canWrite }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Only what was changed on this screen; everything else shows what is saved.
  const [changes, setChanges] = useState({});

  const roster = useQuery({
    queryKey: ['training-roster', sectionId],
    queryFn: () => api.get('/training/enrollments', { params: { sectionId } }).then((r) => r.data),
  });
  // Every batch's records for the day: a student has one day record, so one already made in
  // another batch must be seen here rather than taken over.
  const records = useQuery({
    queryKey: ['attendance-day', date],
    queryFn: () =>
      api
        .get('/academic/attendance', { params: { date, entityType: 'student' } })
        .then((r) => r.data),
  });

  const saved = {};
  const elsewhere = new Set();
  let moduleWise = false;
  for (const r of records.data ?? []) {
    const here = r.sectionId === sectionId;
    if (r.subjectId || r.sessionId) moduleWise ||= here;
    else if (here) saved[r.entityId] = r.status;
    else elsewhere.add(r.entityId);
  }
  const students = (roster.data ?? []).filter((r) => r.status !== 'dropped').map((r) => r.student);
  const open = students.filter((s) => !elsewhere.has(s._id));
  const valueOf = (id) => changes[id] ?? saved[id];
  const unmarked = open.filter((s) => !valueOf(s._id));
  const changed = open.filter((s) => changes[s._id] && changes[s._id] !== saved[s._id]);

  useUnsavedGuard(changed.length > 0);

  const save = useMutation({
    mutationFn: () =>
      api.post('/academic/attendance', {
        date,
        sectionId,
        subjectId: null,
        records: changed.map((s) => ({ entityId: s._id, status: changes[s._id] })),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['attendance-day'] });
      setChanges({});
    },
  });

  const error = roster.error || records.error;
  if (error) {
    const retry = () => Promise.all([roster.refetch(), records.refetch()]);
    return <ErrorNote error={error} onRetry={retry} />;
  }
  if (roster.isLoading || records.isLoading) return <ListSkeleton />;
  if (students.length === 0) return <EmptyState title={t('training.assignments.noStudents')} />;

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 pt-4">
        {moduleWise && (
          <p className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">
            {t('attendance.moduleWise')}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm" role="status" data-testid="unmarked-count">
            {t('attendance.unmarked', { count: unmarked.length, total: open.length })}
          </p>
          {canWrite && (
            <Button
              variant="outline"
              className="h-11"
              disabled={unmarked.length === 0}
              onClick={() =>
                setChanges((c) => ({
                  ...c,
                  ...Object.fromEntries(unmarked.map((s) => [s._id, 'present'])),
                }))
              }
            >
              {t('attendance.markAll')}
            </Button>
          )}
        </div>
        <ul>
          {students.map((s) => (
            <StudentRow
              key={s._id}
              student={s}
              value={valueOf(s._id)}
              disabled={!canWrite || save.isPending || elsewhere.has(s._id)}
              note={elsewhere.has(s._id) ? t('attendance.elsewhere') : null}
              onPick={(status) => setChanges((c) => ({ ...c, [s._id]: status }))}
            />
          ))}
        </ul>
        {save.error && <ErrorNote error={save.error} />}
        {canWrite && (
          <Button
            className="h-11 sm:w-fit"
            disabled={changed.length === 0 || save.isPending}
            onClick={() => save.mutate()}
          >
            {t('attendance.save')}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function DayPicker({ batch, canWrite }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const term = batch.terms.find((x) => x._id === batch.termId);
  // Figures ignore a record outside the run, so such a day is not offered.
  const first = term.startDate.slice(0, 10);
  const end = term.endDate.slice(0, 10);
  const today = localToday();
  const last = end < today ? end : today;
  const asked = params.get('date');
  const inRun = asked && asked >= first && asked <= last;
  const date = inRun ? asked : last;

  if (first > today) return <EmptyState title={t('attendance.notStarted')} />;
  return (
    <>
      <div className="max-w-48">
        <Input
          label={t('attendance.date')}
          type="date"
          className="h-11"
          min={first}
          max={last}
          value={date}
          onChange={(e) => {
            const { value } = e.target;
            if (!value || value < first || value > last) return;
            const next = new URLSearchParams(params);
            next.set('date', value);
            setParams(next, { replace: true });
          }}
        />
      </div>
      <Roll
        key={`${batch.sectionId}|${date}`}
        sectionId={batch.sectionId}
        date={date}
        canWrite={canWrite}
      />
    </>
  );
}

export default function AttendancePage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const batch = useBatch();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('attendance.title')} description={t('attendance.description')} />
      <BatchGate batch={batch}>
        <BatchPicker batch={batch} />
        <DayPicker batch={batch} canWrite={hasPermission(user, 'attendance:write')} />
      </BatchGate>
    </div>
  );
}
