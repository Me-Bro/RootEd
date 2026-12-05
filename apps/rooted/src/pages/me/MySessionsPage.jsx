import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { Badge } from '../../components/ui/Badge.jsx';
import { EmptyState } from '../../components/ui/EmptyState.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { formatDate } from '../../utils/intl.js';
import { clock12 } from '../../utils/sessionWeek.js';

function SessionList({ rows, emptyKey, testId }) {
  const { t } = useTranslation();
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{t(emptyKey)}</p>;
  }
  return (
    <div
      className="flex flex-col divide-y divide-border rounded-lg border border-border"
      data-testid={testId}
    >
      {rows.map((s) => (
        <div
          key={`${s.id}`}
          className="flex flex-col gap-1 p-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0">
            <p className="text-sm font-medium">
              {s.subjectName}
              <span className="font-normal text-muted-foreground"> · {s.batchName}</span>
            </p>
            <p className="text-xs text-muted-foreground">
              {formatDate(s.date)} · {clock12(s.startTime)} - {clock12(s.endTime)} · {s.teacherName}
              {s.topic ? ` · ${s.topic}` : ''}
            </p>
            {s.status === 'cancelled' && s.cancelReason && (
              <p className="text-xs text-destructive">
                {t('academic.sessions.cancelledReason', { reason: s.cancelReason })}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {s.status === 'cancelled' && (
              <Badge variant="danger">{t('academic.sessions.status.cancelled')}</Badge>
            )}
            {s.attendance && (
              <Badge variant="success">{t(`academic.sessions.mark.status.${s.attendance}`)}</Badge>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

// The learner's own lectures (TICKET-012 R26): what is coming up in their batches and what they
// attended. The server returns a whitelist, nothing about anyone else.
export default function MySessionsPage() {
  const { t } = useTranslation();
  const { data, isLoading, isError } = useQuery({
    queryKey: ['me', 'sessions'],
    queryFn: () => api.get('/me/sessions').then((r) => r.data),
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('academic.sessions.mine.title')} />
      {isError && <EmptyState title={t('common.loadFailed')} />}
      {!isLoading && !isError && data && (
        <>
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold">{t('academic.sessions.mine.upcoming')}</h2>
            <SessionList
              rows={data.upcoming}
              emptyKey="academic.sessions.mine.noUpcoming"
              testId="my-upcoming"
            />
          </section>
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold">{t('academic.sessions.mine.attended')}</h2>
            <SessionList
              rows={data.attended}
              emptyKey="academic.sessions.mine.noAttended"
              testId="my-attended"
            />
          </section>
        </>
      )}
    </div>
  );
}
