import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { LEAD_SOURCES } from '@rooted/shared/schemas';
import api from '../../lib/api.js';
import { useClassSections } from '../../hooks/useClassSections.js';
import { apiError } from '../../utils/studyCenter.js';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Input.jsx';
import { SelectField, SelectItem } from '../ui/SelectField.jsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog.jsx';

// Quick add: a name and a phone are enough. A number that already has an open enquiry returns
// that enquiry, and the dialog says so instead of creating a second one.
export default function NewLeadDialog({ onClose, onDone, onOpenExisting }) {
  const { t } = useTranslation();
  const { classes } = useClassSections();
  const [form, setForm] = useState({
    name: '',
    phone: '',
    parentName: '',
    source: 'call',
    interest: '',
    batchId: '',
    nextFollowUpAt: '',
  });
  const [error, setError] = useState('');
  const [existing, setExisting] = useState(null);
  const set = (field) => (value) => setForm((f) => ({ ...f, [field]: value }));
  const onInput = (field) => (e) => set(field)(e.target.value);

  const create = useMutation({
    mutationFn: () => {
      const body = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== ''));
      return api.post('/leads', body).then((r) => r.data);
    },
    onSuccess: ({ lead, duplicate }) => {
      if (duplicate) {
        setExisting(lead);
        return;
      }
      onDone();
      onClose();
    },
    onError: (err) => setError(apiError(err, t('leads.add.failed'))),
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('leads.add.title')}</DialogTitle>
        </DialogHeader>
        <form
          id="new-lead-form"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError('');
            setExisting(null);
            create.mutate();
          }}
        >
          <Input
            label={t('leads.fields.name')}
            value={form.name}
            onChange={onInput('name')}
            maxLength={100}
            required
            data-testid="lead-name"
          />
          <Input
            label={t('leads.fields.phone')}
            type="tel"
            inputMode="tel"
            value={form.phone}
            onChange={onInput('phone')}
            required
            data-testid="lead-phone"
          />
          <Input
            label={t('leads.fields.parentName')}
            value={form.parentName}
            onChange={onInput('parentName')}
            maxLength={100}
          />
          <SelectField
            label={t('leads.fields.source')}
            value={form.source}
            onValueChange={set('source')}
          >
            {LEAD_SOURCES.map((s) => (
              <SelectItem key={s} value={s}>
                {t(`leads.source.${s}`)}
              </SelectItem>
            ))}
          </SelectField>
          <Input
            label={t('leads.fields.interest')}
            value={form.interest}
            onChange={onInput('interest')}
            maxLength={300}
          />
          <SelectField
            label={t('leads.fields.batch')}
            value={form.batchId}
            onValueChange={set('batchId')}
            placeholder={t('leads.fields.noBatch')}
          >
            {classes.map((c) => (
              <SelectItem key={c._id} value={c._id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectField>
          <Input
            label={t('leads.fields.nextFollowUp')}
            type="date"
            value={form.nextFollowUpAt}
            onChange={onInput('nextFollowUpAt')}
          />
          {existing && (
            <p
              className="text-sm text-yellow-800 dark:text-yellow-400"
              data-testid="lead-duplicate"
            >
              {t('leads.add.duplicate', { name: existing.name })}{' '}
              <button
                type="button"
                className="underline"
                onClick={() => {
                  onOpenExisting(existing._id);
                  onClose();
                }}
              >
                {t('leads.add.openExisting')}
              </button>
            </p>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="new-lead-form" disabled={create.isPending}>
            {create.isPending ? t('common.saving') : t('leads.add.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
