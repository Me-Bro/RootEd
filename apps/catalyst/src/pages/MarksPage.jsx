import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '@/lib/api.js';
import { useAuth } from '@/contexts/useAuth.js';
import { hasPermission } from '@/lib/access.js';
import { fullName } from '@/lib/format.js';
import { useBatch } from '@/hooks/useBatch.js';
import { useUnsavedGuard } from '@/hooks/useUnsavedGuard.js';
import { BatchGate, BatchPicker } from '@/components/BatchPicker.jsx';
import { ConfirmAction } from '@/components/ConfirmAction.jsx';
import { PageHeader } from '@/components/ui/PageHeader.jsx';
import { Button } from '@/components/ui/Button.jsx';
import { Badge } from '@/components/ui/Badge.jsx';
import { Select } from '@/components/ui/Input.jsx';
import { Card, CardContent } from '@/components/ui/Card.jsx';
import { EmptyState, ErrorNote, ListSkeleton } from '@/components/ui/Feedback.jsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table.jsx';

const TYPES = ['baseline', 'final', 'mock_interview'];
const cell =
  'h-9 rounded-lg border border-input bg-card px-2 text-sm disabled:opacity-60 invalid:border-destructive';

function MarkRow({ student, mark, draft, editable, onEdit, onRemove, removing }) {
  const { t } = useTranslation();
  const name = fullName(student);
  const score = draft?.score ?? mark?.score ?? '';
  const remarks = draft?.remarks ?? mark?.remarks ?? '';
  // An empty score is "not recorded": it is never sent, so say what happens to it instead.
  let note = null;
  if (draft && score === '') {
    if (mark) note = t('marks.emptySaved');
    else if (remarks) note = t('marks.remarkNeedsScore');
  }

  return (
    <TableRow data-testid={`mark-${student.admissionNo}`}>
      <TableCell>
        <div className="font-medium">{name}</div>
        <div className="text-xs text-muted-foreground">{student.admissionNo}</div>
      </TableCell>
      <TableCell>
        <input
          aria-label={t('marks.scoreFor', { name })}
          type="number"
          min="0"
          max="100"
          step="any"
          className={`${cell} w-20`}
          value={score}
          disabled={!editable}
          onChange={(e) => onEdit({ score: e.target.value, remarks })}
        />
      </TableCell>
      <TableCell>
        <input
          aria-label={t('marks.remarkFor', { name })}
          className={`${cell} w-full min-w-40`}
          maxLength={500}
          value={remarks}
          disabled={!editable}
          onChange={(e) => onEdit({ score: String(score), remarks: e.target.value })}
        />
        {note && <p className="mt-1 text-xs text-warning">{note}</p>}
      </TableCell>
      <TableCell>
        {editable && mark && (
          <ConfirmAction
            label={t('marks.remove')}
            ariaLabel={t('marks.removeFor', { name })}
            confirmLabel={t('marks.confirmRemove')}
            confirmAriaLabel={t('marks.confirmRemoveFor', { name })}
            pending={removing}
            onConfirm={onRemove}
          />
        )}
      </TableCell>
    </TableRow>
  );
}

/** One batch's marks for one module and type. Keyed by that set, so a new one starts clean. */
function MarkSheet({ scope, academicYearId }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canWrite = hasPermission(user, 'grades:write');
  const canPublish = hasPermission(user, 'grades:publish');
  const [drafts, setDrafts] = useState({});
  const { sectionId, ...markScope } = scope;

  const roster = useQuery({
    queryKey: ['training-roster', sectionId],
    queryFn: () => api.get('/training/enrollments', { params: { sectionId } }).then((r) => r.data),
  });
  // Without the batch: a student moved here keeps one mark, still stored under the old batch.
  const marksKey = ['marks', markScope];
  const marks = useQuery({
    queryKey: marksKey,
    queryFn: () => api.get('/academic/grades', { params: markScope }).then((r) => r.data),
  });
  const lockKey = ['marks-lock', scope];
  const lock = useQuery({
    queryKey: lockKey,
    queryFn: () => api.get('/academic/grades/lock', { params: scope }).then((r) => r.data),
  });

  const markOf = new Map((marks.data ?? []).map((m) => [m.studentId?._id, m]));
  const students = (roster.data ?? []).filter((r) => r.status !== 'dropped').map((r) => r.student);
  const isChanged = (s) => {
    const draft = drafts[s._id];
    const mark = markOf.get(s._id);
    return (
      draft &&
      (draft.score !== String(mark?.score ?? '') || draft.remarks !== (mark?.remarks ?? ''))
    );
  };
  const changed = students.filter(isChanged);
  const ready = changed.filter((s) => drafts[s._id].score !== '');
  const unscored = students.filter((s) => !markOf.has(s._id)).length;
  const published = Boolean(lock.data?.locked);
  const editable = canWrite && !published;

  useUnsavedGuard(changed.length > 0);

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: marksKey }),
      queryClient.invalidateQueries({ queryKey: lockKey }),
    ]);

  const save = useMutation({
    mutationFn: () =>
      api.post('/academic/grades', {
        grades: ready.map((s) => ({
          ...scope,
          studentId: s._id,
          academicYearId,
          score: Number(drafts[s._id].score),
          remarks: drafts[s._id].remarks,
          // Saving replaces the whole mark, and a weight may have been set in the school app.
          ...(markOf.get(s._id)?.weightage ? { weightage: markOf.get(s._id).weightage } : {}),
        })),
      }),
    onSuccess: async () => {
      const sent = new Set(ready.map((s) => s._id));
      await refresh();
      setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([id]) => !sent.has(id))));
    },
    // Published by someone else meanwhile: show that, and keep what was typed.
    onError: (err) => err.response?.status === 409 && refresh(),
  });
  const remove = useMutation({
    mutationFn: (mark) => api.delete(`/academic/grades/${mark._id}`),
    onSuccess: (_res, mark) => {
      setDrafts((d) => ({ ...d, [mark.studentId._id]: undefined }));
      return refresh();
    },
    onError: refresh,
  });
  const publish = useMutation({
    mutationFn: (action) => api.post(`/academic/grades/${action}`, scope),
    onSuccess: refresh,
  });

  const failed = [roster, marks, lock].find((q) => q.error);
  if (failed) return <ErrorNote error={failed.error} onRetry={failed.refetch} />;
  if (roster.isLoading || marks.isLoading || lock.isLoading) return <ListSkeleton />;
  if (students.length === 0) return <EmptyState title={t('training.assignments.noStudents')} />;

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex max-w-prose flex-col gap-1 text-sm">
            <span>
              <Badge variant={published ? 'success' : 'default'} data-testid="marks-state">
                {published ? t('marks.published') : t('marks.notPublished')}
              </Badge>
            </span>
            <p className="text-muted-foreground">
              {published ? t('marks.publishedHint') : t('marks.publishHint')}
            </p>
          </div>
          {canPublish && published && (
            <Button
              variant="outline"
              disabled={publish.isPending}
              onClick={() => publish.mutate('unlock')}
            >
              {t('marks.unpublish')}
            </Button>
          )}
          {canPublish && !published && changed.length > 0 && (
            <p className="text-sm text-muted-foreground">{t('marks.saveFirst')}</p>
          )}
          {canPublish && !published && changed.length === 0 && unscored === 0 && (
            <Button disabled={publish.isPending} onClick={() => publish.mutate('lock')}>
              {t('marks.publish')}
            </Button>
          )}
          {canPublish && !published && changed.length === 0 && unscored > 0 && (
            <ConfirmAction
              label={t('marks.publish')}
              confirmLabel={t('marks.publishUnscored', { count: unscored })}
              variant="default"
              pending={publish.isPending}
              onConfirm={() => publish.mutate('lock')}
            />
          )}
        </div>
        {publish.error && <ErrorNote error={publish.error} />}
        {remove.error && <ErrorNote error={remove.error} />}

        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready.length) save.mutate();
          }}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('training.common.student')}</TableHead>
                <TableHead>{t('marks.score')}</TableHead>
                <TableHead>{t('marks.remark')}</TableHead>
                <TableHead>
                  <span className="sr-only">{t('marks.remove')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {students.map((s) => (
                <MarkRow
                  key={s._id}
                  student={s}
                  mark={markOf.get(s._id)}
                  draft={drafts[s._id]}
                  editable={editable && !save.isPending}
                  onEdit={(draft) => setDrafts((d) => ({ ...d, [s._id]: draft }))}
                  onRemove={() => remove.mutate(markOf.get(s._id))}
                  removing={remove.isPending}
                />
              ))}
            </TableBody>
          </Table>
          {save.error?.response?.status === 409 ? (
            <p role="alert" className="text-sm text-destructive">
              {t('marks.lockedOnSave')}
            </p>
          ) : (
            save.error && <ErrorNote error={save.error} />
          )}
          {canWrite && (
            <Button
              type="submit"
              className="w-fit"
              disabled={!editable || ready.length === 0 || save.isPending}
            >
              {t('marks.save')}
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

export default function MarksPage() {
  const { t } = useTranslation();
  const batch = useBatch();
  const [params, setParams] = useSearchParams();
  const subjects = useQuery({
    queryKey: ['subjects'],
    queryFn: () => api.get('/academic/subjects').then((r) => r.data),
  });

  // In the URL like the batch and run, so a reload or a shared link keeps them.
  const pick = (key) => (e) => {
    const next = new URLSearchParams(params);
    next.set(key, e.target.value);
    setParams(next, { replace: true });
  };
  const subjectId = params.get('subject') || subjects.data?.[0]?._id;
  const assessmentType = TYPES.includes(params.get('type')) ? params.get('type') : TYPES[0];
  const scope = { sectionId: batch.sectionId, termId: batch.termId, subjectId, assessmentType };
  const term = batch.terms.find((x) => x._id === batch.termId);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('marks.title')} description={t('marks.description')} />
      <BatchGate batch={batch}>
        <BatchPicker batch={batch} />
        {subjects.isLoading && <ListSkeleton rows={3} />}
        {subjects.error && <ErrorNote error={subjects.error} onRetry={subjects.refetch} />}
        {subjects.data?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {t('setup.needSubject')}{' '}
            <Link to="/setup" className="font-medium underline">
              {t('setup.goSetup')}
            </Link>
          </p>
        )}
        {subjectId && term && (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-48">
                <Select label={t('marks.module')} value={subjectId} onChange={pick('subject')}>
                  {subjects.data?.map((s) => (
                    <option key={s._id} value={s._id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="min-w-48">
                <Select label={t('marks.type')} value={assessmentType} onChange={pick('type')}>
                  {TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(`me.assessmentTypes.${type}`)}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            <MarkSheet
              key={Object.values(scope).join('|')}
              scope={scope}
              academicYearId={term.academicYearId}
            />
          </>
        )}
      </BatchGate>
    </div>
  );
}
