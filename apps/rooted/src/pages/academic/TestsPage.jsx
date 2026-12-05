import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import { Badge } from '../../components/ui/Badge.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { EmptyState } from '../../components/ui/EmptyState.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import NewTestDialog from '../../components/tests/NewTestDialog.jsx';
import { formatDate } from '../../utils/intl.js';

// The test series of every batch, newest first (TICKET-012 R27). Marks are entered on the
// test's own page.
export default function TestsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const canWrite = (user?.permissions ?? []).includes('grades:write');
  const [creating, setCreating] = useState(false);

  const {
    data: tests = [],
    isLoading,
    isError,
  } = useQuery({
    queryKey: ['tests'],
    queryFn: () => api.get('/academic/tests').then((r) => r.data),
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('academic.tests.title')}
        description={t('academic.tests.description')}
        action={
          canWrite && (
            <Button onClick={() => setCreating(true)} data-testid="new-test">
              {t('academic.tests.new')}
            </Button>
          )
        }
      />

      {isError && <EmptyState title={t('common.loadFailed')} />}
      {!isLoading && !isError && tests.length === 0 && (
        <EmptyState title={t('academic.tests.empty')} description={t('academic.tests.emptyHint')} />
      )}

      {tests.length > 0 && (
        <div
          className="flex flex-col divide-y divide-border rounded-lg border border-border"
          data-testid="test-list"
        >
          {tests.map((test) => (
            <Link
              key={test._id}
              to={`/academic/tests/${test._id}`}
              className="flex flex-col gap-1 p-3 hover:bg-muted/50 sm:flex-row sm:items-center sm:justify-between"
              data-testid="test-row"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium">{test.title}</p>
                <p className="text-xs text-muted-foreground">
                  {test.batchName} · {formatDate(test.date)} ·{' '}
                  {t('academic.tests.entered', { n: test.enteredCount })}
                </p>
              </div>
              <Badge variant={test.status === 'published' ? 'success' : 'outline'}>
                {t(`academic.tests.status.${test.status}`)}
              </Badge>
            </Link>
          ))}
        </div>
      )}

      {creating && (
        <NewTestDialog
          onClose={() => setCreating(false)}
          onCreated={(test) => navigate(`/academic/tests/${test._id}`)}
        />
      )}
    </div>
  );
}
