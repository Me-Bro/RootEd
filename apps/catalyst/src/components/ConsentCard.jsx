import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { PLACEMENT_CONSENT_NOTICE_VERSION } from '@rooted/shared/constants';
import api from '@/lib/api.js';
import { useAuth } from '@/contexts/useAuth.js';
import { hasPermission } from '@/lib/access.js';
import { fmtDate } from '@/lib/format.js';
import { ConfirmAction } from '@/components/ConfirmAction.jsx';
import { Button } from '@/components/ui/Button.jsx';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card.jsx';
import { ErrorNote, Spinner } from '@/components/ui/Feedback.jsx';

const KEY = ['my-placement-consent'];

function stateKey({ granted, source }) {
  if (granted === null) return 'undecided';
  if (!granted) return 'withdrawn';
  return source === 'student' ? 'agreed' : 'recordedByStaff';
}

/**
 * The student's own choice about sharing their details with employers. Nothing is preselected:
 * until they agree, the answer is no. The wording is versioned, so change
 * PLACEMENT_CONSENT_NOTICE_VERSION when its meaning changes.
 */
export function ConsentCard() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: KEY,
    queryFn: () => api.get('/me/placement-consent').then((r) => r.data),
  });
  const decide = useMutation({
    mutationFn: (granted) =>
      api.put('/me/placement-consent', {
        granted,
        ...(granted ? { noticeVersion: PLACEMENT_CONSENT_NOTICE_VERSION } : {}),
      }),
    onSuccess: ({ data }) => queryClient.setQueryData(KEY, data),
  });
  const consent = query.data;

  return (
    <Card data-testid="consent-card">
      <CardHeader>
        <CardTitle as="h2">{t('me.consent.title')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <dl className="grid max-w-prose gap-2 text-sm">
          {['what', 'who', 'why', 'withdraw'].map((part) => (
            <div key={part}>
              <dt className="font-medium">{t(`me.consent.${part}.label`)}</dt>
              <dd className="text-muted-foreground">{t(`me.consent.${part}.text`)}</dd>
            </div>
          ))}
        </dl>
        {query.isLoading && <Spinner />}
        {query.error && <ErrorNote error={query.error} onRetry={query.refetch} />}
        {consent && (
          <>
            <p className="text-sm font-medium" role="status" data-testid="consent-state">
              {t(`me.consent.state.${stateKey(consent)}`, {
                date: fmtDate(consent.at, i18n.language),
              })}
            </p>
            {hasPermission(user, 'self:training:write') &&
              (consent.granted ? (
                <ConfirmAction
                  label={t('me.consent.withdrawButton')}
                  confirmLabel={t('me.consent.confirmWithdraw')}
                  pending={decide.isPending}
                  onConfirm={() => decide.mutate(false)}
                />
              ) : (
                <Button
                  className="w-fit"
                  disabled={decide.isPending}
                  onClick={() => decide.mutate(true)}
                >
                  {t('me.consent.agreeButton')}
                </Button>
              ))}
          </>
        )}
        {decide.error && <ErrorNote error={decide.error} />}
      </CardContent>
    </Card>
  );
}
