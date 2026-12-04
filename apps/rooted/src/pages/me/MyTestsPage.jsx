import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { Badge } from '../../components/ui/Badge.jsx';
import { EmptyState } from '../../components/ui/EmptyState.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { formatDate } from '../../utils/intl.js';

const fmt = (n) => String(Math.round(n * 100) / 100);

function Trend({ trend }) {
  const { t } = useTranslation();
  if (trend.length < 2) return null;
  return (
    <section className="flex flex-col gap-2" data-testid="my-trend">
      <h2 className="text-sm font-semibold">{t('academic.tests.mine.trend')}</h2>
      <div className="flex items-end gap-2" role="img" aria-label={t('academic.tests.mine.trend')}>
        {trend.map((p) => (
          <div key={p.testId} className="flex w-14 flex-col items-center gap-1">
            <span className="text-xs font-medium">{p.pct}%</span>
            <div className="flex h-24 w-6 flex-col justify-end rounded bg-muted">
              <div
                className="w-full rounded bg-primary"
                style={{ height: `${Math.max(0, Math.min(100, p.pct))}%` }}
              />
            </div>
            <span className="w-full truncate text-center text-[10px] text-muted-foreground">
              {formatDate(p.date)}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

// The learner's own published test results (TICKET-012 R31). The server returns a whitelist:
// nothing about any other learner, and rank only under the coaching profile.
export default function MyTestsPage() {
  const { t } = useTranslation();
  const { data, isLoading, isError } = useQuery({
    queryKey: ['me', 'tests'],
    queryFn: () => api.get('/me/tests').then((r) => r.data),
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('academic.tests.mine.title')} />
      {isError && <EmptyState title={t('common.loadFailed')} />}
      {!isLoading && !isError && data && data.tests.length === 0 && (
        <EmptyState title={t('academic.tests.mine.empty')} />
      )}
      {data && data.tests.length > 0 && (
        <>
          <Trend trend={data.trend} />
          <div className="flex flex-col gap-3" data-testid="my-tests">
            {data.tests.map((test) => (
              <article
                key={test.testId}
                className="flex flex-col gap-2 rounded-lg border border-border p-4"
                data-testid="my-test"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-sm font-semibold">{test.title}</h2>
                  <span className="text-xs text-muted-foreground">{formatDate(test.date)}</span>
                </div>
                {test.absent ? (
                  <Badge variant="outline" className="w-fit">
                    {t('academic.tests.mine.absent')}
                  </Badge>
                ) : (
                  <>
                    <p className="text-2xl font-semibold" data-testid="my-total">
                      {fmt(test.total)}
                      <span className="text-sm font-normal text-muted-foreground">
                        {' '}
                        / {test.maxTotal}
                      </span>
                    </p>
                    {test.rank !== undefined && test.rank !== null && (
                      <div className="flex flex-wrap gap-2" data-testid="my-rank">
                        <Badge variant="default">
                          {t('academic.tests.mine.rank', { rank: test.rank, of: test.rankedCount })}
                        </Badge>
                        <Badge variant="outline">
                          {t('academic.tests.mine.percentile', { value: test.percentile })}
                        </Badge>
                      </div>
                    )}
                    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                      {test.sections.map((s) => (
                        <li key={s.key}>
                          {s.name}: {fmt(s.marks)} / {s.maxMarks}
                        </li>
                      ))}
                    </ul>
                    {test.weakestSection && (
                      <p className="text-xs text-muted-foreground">
                        {t('academic.tests.mine.weakest', { name: test.weakestSection.name })}
                      </p>
                    )}
                  </>
                )}
                {test.remark && <p className="text-sm italic">{test.remark}</p>}
              </article>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
