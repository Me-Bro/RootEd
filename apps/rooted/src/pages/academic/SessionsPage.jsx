import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import { Badge } from '../../components/ui/Badge.jsx';
import { Button, buttonVariants } from '../../components/ui/Button.jsx';
import { EmptyState } from '../../components/ui/EmptyState.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import CancelSessionDialog from '../../components/sessions/CancelSessionDialog.jsx';
import OneOffSessionDialog from '../../components/sessions/OneOffSessionDialog.jsx';
import WorkloadPanel from '../../components/sessions/WorkloadPanel.jsx';
import { formatDate, localDay } from '../../utils/intl.js';
import { clock12, groupByDay, shiftWeek, weekOf } from '../../utils/sessionWeek.js';

const STATUS_VARIANT = { scheduled: 'default', held: 'success', cancelled: 'danger' };

export default function SessionsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const isAdmin = permissions.includes('tenant:admin');
  const canMark = permissions.includes('attendance:write');

  const [week, setWeek] = useState(() => weekOf(localDay()));
  const [cancelling, setCancelling] = useState(null);
  const [oneOffOpen, setOneOffOpen] = useState(false);
  const [notice, setNotice] = useState('');

  const {
    data: sessions = [],
    isLoading,
    isError,
  } = useQuery({
    queryKey: ['class-sessions', week.from, week.to],
    queryFn: () =>
      api
        .get('/academic/sessions', { params: { from: week.from, to: week.to } })
        .then((r) => r.data),
  });

  const generate = useMutation({
    mutationFn: () => api.post('/academic/sessions/generate', week).then((r) => r.data),
    onSuccess: (result) => {
      setNotice(t('academic.sessions.generated', result));
      queryClient.invalidateQueries({ queryKey: ['class-sessions'] });
    },
    onError: (err) => setNotice(err.response?.data?.error || t('academic.sessions.generateFailed')),
  });

  const groups = groupByDay(sessions);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('academic.sessions.title')}
        description={t('academic.sessions.subtitle')}
        action={
          isAdmin && (
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button variant="outline" onClick={() => setOneOffOpen(true)}>
                {t('academic.sessions.addOneOff')}
              </Button>
              <Button onClick={() => generate.mutate()} disabled={generate.isPending}>
                {generate.isPending ? t('common.saving') : t('academic.sessions.generate')}
              </Button>
            </div>
          )
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          aria-label={t('academic.sessions.prevWeek')}
          onClick={() => setWeek((w) => shiftWeek(w, -1))}
        >
          {t('academic.sessions.prevWeek')}
        </Button>
        <span className="text-sm font-medium" data-testid="session-week">
          {t('academic.sessions.weekOf', { from: formatDate(week.from), to: formatDate(week.to) })}
        </span>
        <Button
          variant="outline"
          size="sm"
          aria-label={t('academic.sessions.nextWeek')}
          onClick={() => setWeek((w) => shiftWeek(w, 1))}
        >
          {t('academic.sessions.nextWeek')}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setWeek(weekOf(localDay()))}>
          {t('academic.sessions.thisWeek')}
        </Button>
      </div>

      {notice && (
        <p role="status" className="text-sm text-muted-foreground" data-testid="session-notice">
          {notice}
        </p>
      )}

      {isError && <p className="text-sm text-destructive">{t('common.loadFailed')}</p>}

      {!isLoading && !isError && groups.length === 0 && (
        <EmptyState
          title={t('academic.sessions.empty')}
          description={isAdmin ? t('academic.sessions.emptyHint') : undefined}
        />
      )}

      <div className="flex flex-col gap-5">
        {groups.map((group) => (
          <section key={group.day} className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold text-muted-foreground">
              {t(`common.weekdays.${weekdayKey(group.day)}`)}, {formatDate(group.day)}
            </h2>
            <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {group.sessions.map((s) => (
                <div
                  key={s._id}
                  className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
                  data-testid="session-row"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium">
                      {s.subjectName}
                      <span className="font-normal text-muted-foreground"> · {s.batchName}</span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {clock12(s.startTime)} - {clock12(s.endTime)} · {s.teacherName}
                      {s.room ? ` · ${s.room}` : ''}
                      {s.topic ? ` · ${s.topic}` : ''}
                    </p>
                    {s.status === 'cancelled' && s.cancelReason && (
                      <p className="text-xs text-destructive">
                        {t('academic.sessions.cancelledReason', { reason: s.cancelReason })}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {s.kind !== 'regular' && (
                      <Badge variant="outline">{t(`academic.sessions.kind.${s.kind}`)}</Badge>
                    )}
                    <Badge variant={STATUS_VARIANT[s.status]}>
                      {t(`academic.sessions.status.${s.status}`)}
                    </Badge>
                    {canMark && s.status !== 'cancelled' && (
                      <Link
                        to={`/academic/sessions/${s._id}/mark`}
                        className={buttonVariants({
                          size: 'sm',
                          variant: s.status === 'held' ? 'outline' : 'default',
                        })}
                      >
                        {s.status === 'held'
                          ? t('academic.sessions.review')
                          : t('academic.sessions.markAction')}
                      </Link>
                    )}
                    {isAdmin && s.status === 'scheduled' && (
                      <Button size="sm" variant="outline" onClick={() => setCancelling(s)}>
                        {t('academic.sessions.cancel')}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>

      <WorkloadPanel />

      {cancelling && (
        <CancelSessionDialog
          session={cancelling}
          onClose={() => setCancelling(null)}
          onDone={() => queryClient.invalidateQueries({ queryKey: ['class-sessions'] })}
        />
      )}
      {oneOffOpen && (
        <OneOffSessionDialog
          onClose={() => setOneOffOpen(false)}
          onDone={() => queryClient.invalidateQueries({ queryKey: ['class-sessions'] })}
        />
      )}
    </div>
  );
}

const WEEKDAY_KEYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
function weekdayKey(day) {
  return WEEKDAY_KEYS[new Date(`${day}T00:00:00Z`).getUTCDay()];
}
