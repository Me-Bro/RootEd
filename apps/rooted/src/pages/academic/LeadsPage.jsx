import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import { useCentreProfile } from '../../hooks/useCentreProfile.js';
import { Badge } from '../../components/ui/Badge.jsx';
import { Button, buttonVariants } from '../../components/ui/Button.jsx';
import { EmptyState } from '../../components/ui/EmptyState.jsx';
import { Input } from '../../components/ui/Input.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import FollowUpPanel from '../../components/leads/FollowUpPanel.jsx';
import LeadDetailDialog from '../../components/leads/LeadDetailDialog.jsx';
import NewLeadDialog from '../../components/leads/NewLeadDialog.jsx';
import { formatDate } from '../../utils/intl.js';
import { demoTerm, groupLeadsByStage } from '../../utils/leads.js';

// The enquiry funnel (TICKET-012 R41-R48): every enquiry in a column per stage, the
// follow-up queue above it. The board shows the open stages always, admitted and lost only
// when they have someone.
export default function LeadsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { profile } = useCentreProfile();
  const termLabel = t(`leads.term.${demoTerm(profile)}`);
  const canWrite = (user?.permissions ?? []).includes('leads:write');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['leads', { q }],
    queryFn: () => api.get('/leads', { params: q ? { q } : {} }).then((r) => r.data),
  });
  const leads = data?.leads ?? [];
  const columns = groupLeadsByStage(leads).filter(
    (g) => g.leads.length > 0 || !['admitted', 'lost'].includes(g.stage)
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('leads.title')}
        description={t('leads.description')}
        action={
          <div className="flex gap-2">
            <Link to="/leads/report" className={buttonVariants({ variant: 'outline' })}>
              {t('leads.report.link')}
            </Link>
            {canWrite && (
              <Button onClick={() => setAdding(true)} data-testid="new-lead">
                {t('leads.new')}
              </Button>
            )}
          </div>
        }
      />

      <FollowUpPanel onOpen={setOpenId} />

      <Input
        label={t('leads.search')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        data-testid="lead-search"
      />

      {isError && <EmptyState title={t('common.loadFailed')} />}
      {!isLoading && !isError && leads.length === 0 && (
        <EmptyState title={t('leads.empty')} description={t('leads.emptyHint')} />
      )}

      {leads.length > 0 && (
        <div
          className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4"
          data-testid="lead-board"
        >
          {columns.map(({ stage, leads: inStage }) => (
            <section
              key={stage}
              className="flex flex-col gap-2"
              data-testid={`lead-column-${stage}`}
            >
              <h2 className="text-sm font-medium">
                {t(`leads.stage.${stage}`, { term: termLabel })}
                <span className="ml-1.5 text-muted-foreground">({inStage.length})</span>
              </h2>
              {inStage.map((l) => (
                <button
                  key={l._id}
                  type="button"
                  onClick={() => setOpenId(l._id)}
                  className="flex flex-col gap-1 rounded-lg border border-border p-3 text-left hover:bg-muted/50"
                  data-testid="lead-card"
                >
                  <span className="text-sm font-medium">{l.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {[l.phone, l.batchName, l.interest].filter(Boolean).join(' · ')}
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    <Badge variant="outline">{t(`leads.source.${l.source}`)}</Badge>
                    {l.nextFollowUpAt && stage !== 'admitted' && stage !== 'lost' && (
                      <Badge variant="secondary">{formatDate(l.nextFollowUpAt)}</Badge>
                    )}
                  </span>
                </button>
              ))}
            </section>
          ))}
        </div>
      )}

      {adding && (
        <NewLeadDialog
          onClose={() => setAdding(false)}
          onOpenExisting={setOpenId}
          onDone={() => queryClient.invalidateQueries({ queryKey: ['leads'] })}
        />
      )}
      {openId && (
        <LeadDetailDialog leadId={openId} canWrite={canWrite} onClose={() => setOpenId(null)} />
      )}
    </div>
  );
}
