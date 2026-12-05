import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { cn } from '../../lib/utils.js';
import { Badge } from '../../components/ui/Badge.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { EmptyState } from '../../components/ui/EmptyState.jsx';
import { Input } from '../../components/ui/Input.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { formatDate } from '../../utils/intl.js';
import { buildExceptions, clock12, countStatuses } from '../../utils/sessionWeek.js';

const STATUSES = ['present', 'absent', 'late', 'excused'];
const ACTIVE_CLASS = {
  present: 'bg-green-600 text-white border-green-600',
  absent: 'bg-red-600 text-white border-red-600',
  late: 'bg-yellow-500 text-white border-yellow-500',
  excused: 'bg-blue-600 text-white border-blue-600',
};

// One screen, one save: everyone is present until tapped otherwise (TICKET-012 R23).
function MarkSession({ id, data }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Start from what was already saved, so reopening a held lecture shows its marks.
  const [marks, setMarks] = useState(
    () =>
      new Map(
        data.roster
          .filter((r) => r.status && r.status !== 'present')
          .map((r) => [r.studentId, { status: r.status, note: r.note ?? undefined }])
      )
  );
  const [topic, setTopic] = useState(data.session.topic ?? '');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  const session = data?.session;
  const roster = data?.roster ?? [];

  const save = useMutation({
    mutationFn: () =>
      api
        .post(`/academic/sessions/${id}/attendance`, {
          exceptions: buildExceptions(marks),
          topic: topic || undefined,
        })
        .then((r) => r.data),
    onSuccess: () => {
      setSaved(true);
      setError('');
      queryClient.invalidateQueries({ queryKey: ['class-session', id] });
      queryClient.invalidateQueries({ queryKey: ['class-sessions'] });
    },
    onError: (err) => setError(err.response?.data?.error || t('academic.sessions.saveFailed')),
  });

  function setStatus(studentId, status) {
    setSaved(false);
    setMarks((prev) => {
      const next = new Map(prev);
      if (status === 'present') next.delete(studentId);
      else next.set(studentId, { status });
      return next;
    });
  }

  const counts = countStatuses(roster, marks);
  const cancelled = session?.status === 'cancelled';

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('academic.sessions.mark.title')}
        description={
          session &&
          `${session.subjectName} · ${session.batchName} · ${formatDate(session.date)} · ${clock12(
            session.startTime
          )} - ${clock12(session.endTime)}`
        }
        backTo="/academic/sessions"
        backLabel={t('academic.sessions.mark.back')}
      />

      {cancelled && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {t('academic.sessions.mark.cancelledNotice')}
        </p>
      )}

      {session && !cancelled && roster.length === 0 && (
        <EmptyState title={t('academic.sessions.mark.noLearners')} />
      )}

      {session && !cancelled && roster.length > 0 && (
        <>
          <p className="text-sm text-muted-foreground">{t('academic.sessions.mark.hint')}</p>

          <div className="flex flex-wrap items-center gap-2" data-testid="mark-counts">
            <Badge variant="success">
              {t('academic.sessions.mark.countPresent', { n: counts.present })}
            </Badge>
            <Badge variant="danger">
              {t('academic.sessions.mark.countAbsent', { n: counts.absent })}
            </Badge>
            <Badge variant="warning">
              {t('academic.sessions.mark.countLate', { n: counts.late })}
            </Badge>
            <Badge variant="outline">
              {t('academic.sessions.mark.countExcused', { n: counts.excused })}
            </Badge>
          </div>

          <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {roster.map((r) => {
              const status = marks.get(r.studentId)?.status ?? 'present';
              return (
                <div
                  key={r.studentId}
                  className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
                  data-testid="mark-row"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {r.firstName} {r.lastName}
                    </p>
                    <p className="font-mono text-xs text-muted-foreground">{r.admissionNo}</p>
                  </div>
                  <div
                    role="group"
                    aria-label={`${r.firstName} ${r.lastName}`}
                    className="flex gap-1"
                  >
                    {STATUSES.map((s) => (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={status === s}
                        onClick={() => setStatus(r.studentId, s)}
                        className={cn(
                          'h-8 min-w-16 rounded-md border border-input px-2 text-xs font-medium transition-colors',
                          status === s ? ACTIVE_CLASS[s] : 'bg-transparent hover:bg-muted'
                        )}
                      >
                        {t(`academic.sessions.mark.status.${s}`)}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="max-w-md">
            <Input
              label={t('academic.sessions.mark.topic')}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              maxLength={200}
            />
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}
          {saved && (
            <p role="status" className="text-sm text-green-700" data-testid="mark-saved">
              {t('academic.sessions.mark.saved')}
            </p>
          )}

          <div className="sticky bottom-0 z-10 -mx-6 border-t border-border bg-card p-3">
            <div className="mx-auto flex max-w-3xl">
              <Button className="flex-1" onClick={() => save.mutate()} disabled={save.isPending}>
                {save.isPending ? t('common.saving') : t('academic.sessions.mark.save')}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default function MarkSessionPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const { data, isError } = useQuery({
    queryKey: ['class-session', id],
    queryFn: () => api.get(`/academic/sessions/${id}`).then((r) => r.data),
  });
  if (isError) return <p className="text-sm text-destructive">{t('common.loadFailed')}</p>;
  if (!data) return null;
  return <MarkSession key={id} id={id} data={data} />;
}
