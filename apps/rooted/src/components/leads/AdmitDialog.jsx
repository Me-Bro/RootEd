import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useClassSections } from '../../hooks/useClassSections.js';
import { formatCurrency } from '../../utils/intl.js';
import { cyclePrice, splitFeeStructures } from '../../utils/feePlan.js';
import { apiError, localDayString } from '../../utils/studyCenter.js';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Input.jsx';
import { SelectField, SelectItem } from '../ui/SelectField.jsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog.jsx';

const NO_FEE = '__none__';

// The enrol form, prefilled from the enquiry: one request creates the student, the enrolment
// and, if one is picked, the fee. Submitting again after a slow answer returns the same
// student (the server is idempotent), so a double click cannot make two.
export default function AdmitDialog({ lead, onClose, onDone }) {
  const { t } = useTranslation();
  const { classes } = useClassSections();
  const parts = lead.name.trim().split(/\s+/);
  const [form, setForm] = useState({
    firstName: parts[0] ?? '',
    lastName: parts.slice(1).join(' '),
    batchId: lead.batchId ?? '',
    feeStructureId: NO_FEE,
    feeStructureStartDate: localDayString(),
  });
  const [error, setError] = useState('');
  const set = (field) => (value) => setForm((f) => ({ ...f, [field]: value }));
  const onInput = (field) => (e) => set(field)(e.target.value);

  const { data: structures = [] } = useQuery({
    queryKey: ['fee-structures'],
    queryFn: () => api.get('/fee/structures').then((r) => r.data),
  });
  const { cyclePlans, oneOffs } = splitFeeStructures(structures);
  const chosen = [...cyclePlans, ...oneOffs].find((s) => s._id === form.feeStructureId);

  const admit = useMutation({
    mutationFn: () =>
      api
        .post(`/leads/${lead._id}/admit`, {
          firstName: form.firstName.trim() || undefined,
          lastName: form.lastName.trim() || undefined,
          batchId: form.batchId || undefined,
          ...(chosen
            ? {
                feeStructureId: chosen._id,
                ...(chosen.cycle ? { feeStructureStartDate: form.feeStructureStartDate } : {}),
              }
            : {}),
        })
        .then((r) => r.data),
    onSuccess: (data) => {
      onDone(data);
      onClose();
    },
    onError: (err) =>
      setError(
        err.response?.status === 409 && /full/i.test(err.response?.data?.error ?? '')
          ? t('leads.admit.full')
          : apiError(err, t('leads.admit.failed'))
      ),
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('leads.admit.title')}</DialogTitle>
        </DialogHeader>
        <form
          id="admit-lead-form"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError('');
            admit.mutate();
          }}
        >
          <div className="flex gap-3">
            <Input
              label={t('leads.admit.firstName')}
              value={form.firstName}
              onChange={onInput('firstName')}
              required
              data-testid="admit-first-name"
            />
            <Input
              label={t('leads.admit.lastName')}
              value={form.lastName}
              onChange={onInput('lastName')}
            />
          </div>
          <SelectField
            label={t('leads.fields.batch')}
            value={form.batchId}
            onValueChange={set('batchId')}
            placeholder={t('leads.admit.pickBatch')}
          >
            {classes.map((c) => (
              <SelectItem key={c._id} value={c._id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectField>
          <SelectField
            label={t('leads.admit.fee')}
            value={form.feeStructureId}
            onValueChange={set('feeStructureId')}
          >
            <SelectItem value={NO_FEE}>{t('leads.admit.noFee')}</SelectItem>
            {[...cyclePlans, ...oneOffs].map((s) => (
              <SelectItem key={s._id} value={s._id}>
                {`${s.name} (${formatCurrency(cyclePrice(s))})`}
              </SelectItem>
            ))}
          </SelectField>
          {chosen?.cycle && (
            <Input
              label={t('leads.admit.startDate')}
              type="date"
              value={form.feeStructureStartDate}
              onChange={onInput('feeStructureStartDate')}
              required
            />
          )}
          {error && (
            <p className="text-sm text-destructive" data-testid="admit-error">
              {error}
            </p>
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            form="admit-lead-form"
            disabled={admit.isPending || !form.firstName.trim() || !form.batchId}
            data-testid="admit-submit"
          >
            {admit.isPending ? t('common.saving') : t('leads.admit.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
