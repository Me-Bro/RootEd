import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useCentreProfile } from '../../hooks/useCentreProfile.js';
import { EmptyState } from '../../components/ui/EmptyState.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { demoTerm } from '../../utils/leads.js';

const pct = (rate) => (rate === null || rate === undefined ? '-' : `${Math.round(rate * 100)}%`);

// Conversion by stage, source and month (R47).
export default function LeadReportPage() {
  const { t } = useTranslation();
  const { profile } = useCentreProfile();
  const termLabel = t(`leads.term.${demoTerm(profile)}`);
  const { data, isLoading, isError } = useQuery({
    queryKey: ['leads', 'report'],
    queryFn: () => api.get('/leads/report').then((r) => r.data),
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('leads.report.title')}
        description={t('leads.report.description')}
        backTo="/leads"
        backLabel={t('leads.title')}
      />
      {isError && <EmptyState title={t('common.loadFailed')} />}
      {!isLoading && !isError && data?.total === 0 && <EmptyState title={t('leads.report.none')} />}
      {data?.total > 0 && (
        <>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4" data-testid="funnel-summary">
            <Stat label={t('leads.report.total')} value={data.total} />
            <Stat label={t('leads.report.admitted')} value={data.admitted} />
            <Stat label={t('leads.report.lost')} value={data.lost} />
            <Stat label={t('leads.report.conversion')} value={pct(data.conversionRate)} />
          </div>

          <Table
            title={t('leads.report.byStage')}
            testId="funnel-stages"
            head={[t('leads.report.stage'), t('leads.report.count'), t('leads.report.reached')]}
            rows={data.stages.map((s) => [
              t(`leads.stage.${s.stage}`, { term: termLabel }),
              s.count,
              s.stage === 'lost' ? '-' : `${s.reached} (${pct(s.rate)})`,
            ])}
          />
          <Table
            title={t('leads.report.bySource')}
            testId="funnel-sources"
            head={[
              t('leads.fields.source'),
              t('leads.report.count'),
              t('leads.report.admitted'),
              t('leads.report.rate'),
            ]}
            rows={data.bySource.map((s) => [
              t(`leads.source.${s.source}`),
              s.total,
              s.admitted,
              pct(s.rate),
            ])}
          />
          <Table
            title={t('leads.report.byMonth')}
            testId="funnel-months"
            head={[
              t('leads.report.month'),
              t('leads.report.count'),
              t('leads.report.admitted'),
              t('leads.report.rate'),
            ]}
            rows={data.byMonth.map((m) => [m.month, m.total, m.admitted, pct(m.rate)])}
          />
        </>
      )}
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold">{value}</p>
    </div>
  );
}

function Table({ title, head, rows, testId }) {
  return (
    <section className="flex flex-col gap-2" data-testid={testId}>
      <h2 className="text-sm font-medium">{title}</h2>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              {head.map((h) => (
                <th key={h} className="px-3 py-2 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j} className="px-3 py-2">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
