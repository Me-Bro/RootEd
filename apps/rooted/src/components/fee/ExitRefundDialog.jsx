import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Input.jsx';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog.jsx';
import { formatCurrency } from '../../utils/intl.js';
import { apiError, localDayString } from '../../utils/studyCenter.js';

// A coaching learner leaves: shows the pro-rata refund for the days of the batch they
// used (a preview that writes nothing), then confirms it. Someone with fees:read may look;
// the server refuses the confirm without fees:write.
export default function ExitRefundDialog({ open, onOpenChange, studentId, canConfirm }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [exitDate, setExitDate] = useState(localDayString());
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const preview = useQuery({
    queryKey: ['exit-refund', studentId, exitDate],
    enabled: open && !done && Boolean(exitDate),
    retry: false,
    queryFn: () =>
      api
        .get(`/fee/students/${studentId}/exit-refund`, { params: { exitDate } })
        .then((r) => r.data),
  });
  const data = preview.data;

  const confirm = useMutation({
    mutationFn: () =>
      api
        .post(`/fee/students/${studentId}/exit-refund`, {
          exitDate,
          reason: reason || undefined,
        })
        .then((r) => r.data),
    onSuccess: () => {
      setDone(true);
      setError('');
      queryClient.invalidateQueries({ queryKey: ['student-fee-assignments', studentId] });
      queryClient.invalidateQueries({ queryKey: ['student', studentId] });
      queryClient.invalidateQueries({ queryKey: ['fee-payments'] });
    },
    onError: (err) => {
      setError(apiError(err, t('fee.exitRefund.failed')));
      // A part-failed refund leaves a plan on the server: reload so the dialog offers to finish it.
      queryClient.invalidateQueries({ queryKey: ['exit-refund', studentId] });
    },
  });

  function close() {
    onOpenChange(false);
    setReason('');
    setError('');
    setDone(false);
  }

  const row = (label, value, testId) => (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium" data-testid={testId}>
        {value}
      </dd>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent className="sm:max-w-md" data-testid="exit-refund-dialog">
        <DialogHeader>
          <DialogTitle>{t('fee.exitRefund.title')}</DialogTitle>
        </DialogHeader>

        {done ? (
          <p role="status" className="text-sm" data-testid="exit-refund-done">
            {t('fee.exitRefund.done')}
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            <Input
              label={t('fee.exitRefund.exitDate')}
              type="date"
              value={exitDate}
              onChange={(e) => setExitDate(e.target.value)}
            />

            {preview.isLoading && (
              <p className="text-sm text-muted-foreground">{t('fee.exitRefund.loading')}</p>
            )}
            {preview.isError && (
              <p role="alert" className="text-sm text-destructive">
                {apiError(preview.error, t('fee.exitRefund.loadFailed'))}
              </p>
            )}

            {data && (
              <>
                <dl className="flex flex-col gap-1.5 text-sm">
                  {row(t('fee.exitRefund.batch'), data.batch, 'exit-batch')}
                  {row(t('fee.exitRefund.course'), formatCurrency(data.feeTotal), 'exit-fee')}
                  {row(t('fee.exitRefund.paid'), formatCurrency(data.paid), 'exit-paid')}
                  {row(
                    t('fee.exitRefund.consumed'),
                    formatCurrency(data.consumed),
                    'exit-consumed'
                  )}
                  {row(
                    t('fee.exitRefund.refundable'),
                    formatCurrency(data.refundable),
                    'exit-refundable'
                  )}
                </dl>
                <p className="text-xs text-muted-foreground">
                  {t('fee.exitRefund.days', {
                    elapsed: data.elapsedDays,
                    total: data.totalDays,
                  })}
                </p>
                {data.pendingRefund && (
                  <p
                    role="alert"
                    className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900"
                    data-testid="exit-refund-pending"
                  >
                    {t('fee.exitRefund.pending')}
                  </p>
                )}
                {data.outsideWindow && (
                  <p
                    role="alert"
                    className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900"
                    data-testid="exit-outside-window"
                  >
                    {t('fee.exitRefund.outsideWindow')}
                  </p>
                )}
                {canConfirm && (
                  <Input
                    label={t('fee.exitRefund.reason')}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                )}
              </>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {done ? t('common.close') : t('common.cancel')}
          </Button>
          {!done && canConfirm && (
            <Button
              onClick={() => confirm.mutate()}
              disabled={!data || confirm.isPending}
              data-testid="exit-refund-confirm"
            >
              {confirm.isPending
                ? t('fee.exitRefund.confirming')
                : data?.pendingRefund
                  ? t('fee.exitRefund.finish')
                  : t('fee.exitRefund.confirm')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
