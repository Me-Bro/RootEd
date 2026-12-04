import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { Badge } from '../ui/Badge.jsx';
import { formatDate } from '../../utils/intl.js';
import { clock12 } from '../../utils/sessionWeek.js';

// Lectures a learner was absent from, with topic and teacher, for recovery (R24).
export default function MissedLecturesCard({ studentId }) {
  const { t } = useTranslation();
  const {
    data = [],
    isLoading,
    isError,
  } = useQuery({
    queryKey: ['missed-sessions', studentId],
    queryFn: () =>
      api.get('/academic/attendance/missed', { params: { studentId } }).then((r) => r.data),
  });

  if (isLoading) return null;
  if (isError) return <p className="text-sm text-destructive">{t('common.loadFailed')}</p>;
  if (data.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('academic.sessions.missed.empty')}</p>;
  }
  return (
    <ul className="flex flex-col divide-y divide-border" data-testid="missed-lectures">
      {data.map((m) => (
        <li key={m.sessionId} className="flex items-start justify-between gap-2 py-2 text-sm">
          <div className="min-w-0">
            <p className="font-medium">{m.subjectName}</p>
            <p className="text-xs text-muted-foreground">
              {formatDate(m.date)} · {clock12(m.startTime)} · {m.teacherName}
              {m.topic ? ` · ${m.topic}` : ''}
            </p>
          </div>
          <Badge variant={m.status === 'excused' ? 'outline' : 'danger'}>
            {t(`academic.sessions.mark.status.${m.status}`)}
          </Badge>
        </li>
      ))}
    </ul>
  );
}
