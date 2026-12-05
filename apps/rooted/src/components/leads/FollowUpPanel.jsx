import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { formatDate } from '../../utils/intl.js';
import { Badge } from '../ui/Badge.jsx';

// Today's and overdue follow-ups, oldest first. `onOpen(leadId)` opens the enquiry.
export default function FollowUpPanel({ onOpen }) {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: ['leads', 'followups'],
    queryFn: () => api.get('/leads/followups').then((r) => r.data),
    refetchInterval: 60_000,
  });
  const leads = data?.leads ?? [];

  return (
    <section
      className="flex flex-col gap-2 rounded-lg border border-border p-3"
      data-testid="followup-panel"
    >
      <h2 className="text-sm font-medium">
        {t('leads.followUps.title')}
        {leads.length > 0 && <span className="ml-1.5 text-muted-foreground">({leads.length})</span>}
      </h2>
      {leads.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('leads.followUps.empty')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {leads.map((l) => (
            <li key={l._id}>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 py-2 text-left hover:bg-muted/50"
                onClick={() => onOpen(l._id)}
                data-testid="followup-row"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{l.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[l.phone, l.batchName, l.interest].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <Badge variant={l.overdue ? 'danger' : 'warning'}>
                  {l.overdue
                    ? t('leads.followUps.overdue', { date: formatDate(l.nextFollowUpAt) })
                    : t('leads.followUps.today')}
                </Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
