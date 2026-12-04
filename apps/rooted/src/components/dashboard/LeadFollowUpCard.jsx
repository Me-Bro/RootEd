import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { hasCoachingOrg } from '@rooted/shared/utils';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/Card.jsx';

// Follow-ups due today and overdue, on the dashboard of a coaching or tuition center.
// Renders nothing for anyone who cannot read enquiries or at any other org type.
export default function LeadFollowUpCard() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const allowed = hasCoachingOrg(user?.orgType) && (user?.permissions ?? []).includes('leads:read');
  const { data } = useQuery({
    queryKey: ['leads', 'followups'],
    enabled: allowed,
    queryFn: () => api.get('/leads/followups').then((r) => r.data),
    refetchInterval: 60_000,
  });
  if (!allowed) return null;

  return (
    <Card data-testid="lead-followup-card" className="sm:max-w-sm">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t('leads.followUps.cardTitle')}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        <p className="text-3xl font-semibold" data-testid="lead-followup-count">
          {data?.count ?? 0}
        </p>
        <p className="text-sm text-muted-foreground">
          {data?.overdueCount
            ? t('leads.followUps.cardOverdue', { count: data.overdueCount })
            : t('leads.followUps.cardClear')}
        </p>
        <Link to="/leads" className="mt-1 text-xs text-primary hover:underline">
          {t('leads.followUps.view')}
        </Link>
      </CardContent>
    </Card>
  );
}
