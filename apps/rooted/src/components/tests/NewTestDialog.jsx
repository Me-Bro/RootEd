import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useClassSections } from '../../hooks/useClassSections.js';
import { useCentreProfile } from '../../hooks/useCentreProfile.js';
import { localDay } from '../../utils/intl.js';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Input.jsx';
import { SelectField, SelectItem } from '../ui/SelectField.jsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog.jsx';

const blankSection = () => ({ name: '', maxMarks: '' });

// A test of one batch: its sections (each with a maximum) and, for the coaching profile,
// optional negative marking. Marks are entered later, on the test's own page.
export default function NewTestDialog({ onClose, onCreated }) {
  const { t } = useTranslation();
  const { sections: batches } = useClassSections();
  const { has } = useCentreProfile();
  const [form, setForm] = useState({ sectionId: '', title: '', date: localDay() });
  const [sections, setSections] = useState([blankSection()]);
  const [negative, setNegative] = useState({ enabled: false, perCorrect: '4', perWrong: '1' });
  const [error, setError] = useState('');

  const setSection = (index, field) => (e) =>
    setSections((rows) =>
      rows.map((r, i) => (i === index ? { ...r, [field]: e.target.value } : r))
    );

  const create = useMutation({
    mutationFn: () =>
      api
        .post('/academic/tests', {
          ...form,
          sections: sections.map((s) => ({ name: s.name.trim(), maxMarks: Number(s.maxMarks) })),
          ...(negative.enabled && {
            negativeMarking: {
              enabled: true,
              perCorrect: Number(negative.perCorrect),
              perWrong: Number(negative.perWrong),
            },
          }),
        })
        .then((r) => r.data),
    onSuccess: (test) => {
      onCreated(test);
      onClose();
    },
    onError: (err) => setError(err.response?.data?.error || t('academic.tests.saveFailed')),
  });

  const ready =
    form.sectionId &&
    form.title.trim() &&
    form.date &&
    sections.every((s) => s.name.trim() && Number(s.maxMarks) > 0);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('academic.tests.newTitle')}</DialogTitle>
        </DialogHeader>
        <form
          id="new-test-form"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <SelectField
            label={t('academic.tests.batch')}
            value={form.sectionId}
            onValueChange={(v) => setForm((f) => ({ ...f, sectionId: v }))}
            placeholder={t('academic.tests.pickBatch')}
          >
            {batches.map((b) => (
              <SelectItem key={b._id} value={b._id}>
                {b.label}
              </SelectItem>
            ))}
          </SelectField>
          <Input
            label={t('academic.tests.name')}
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            maxLength={120}
            required
          />
          <Input
            label={t('academic.tests.date')}
            type="date"
            value={form.date}
            onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
            required
          />

          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">{t('academic.tests.sectionsLegend')}</legend>
            {sections.map((s, i) => (
              <div key={i} className="flex items-end gap-2" data-testid="test-section-row">
                <Input
                  label={t('academic.tests.sectionName')}
                  value={s.name}
                  onChange={setSection(i, 'name')}
                  maxLength={60}
                />
                <Input
                  label={t('academic.tests.maxMarks')}
                  type="number"
                  min="1"
                  step="any"
                  value={s.maxMarks}
                  onChange={setSection(i, 'maxMarks')}
                  className="w-28"
                />
                {sections.length > 1 && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setSections((rows) => rows.filter((_, j) => j !== i))}
                  >
                    {t('academic.tests.removeSection')}
                  </Button>
                )}
              </div>
            ))}
            {sections.length < 12 && (
              <Button
                type="button"
                variant="outline"
                className="w-fit"
                onClick={() => setSections((rows) => [...rows, blankSection()])}
              >
                {t('academic.tests.addSection')}
              </Button>
            )}
          </fieldset>

          {has('negativeMarking') && (
            <fieldset className="flex flex-col gap-2">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={negative.enabled}
                  onChange={(e) => setNegative((n) => ({ ...n, enabled: e.target.checked }))}
                />
                {t('academic.tests.negativeMarking')}
              </label>
              {negative.enabled && (
                <>
                  <div className="flex gap-3">
                    <Input
                      label={t('academic.tests.perCorrect')}
                      type="number"
                      min="0.25"
                      step="any"
                      value={negative.perCorrect}
                      onChange={(e) => setNegative((n) => ({ ...n, perCorrect: e.target.value }))}
                    />
                    <Input
                      label={t('academic.tests.perWrong')}
                      type="number"
                      min="0"
                      step="any"
                      value={negative.perWrong}
                      onChange={(e) => setNegative((n) => ({ ...n, perWrong: e.target.value }))}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t('academic.tests.negativeHint')}
                  </p>
                </>
              )}
            </fieldset>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="new-test-form" disabled={!ready || create.isPending}>
            {create.isPending ? t('common.saving') : t('academic.tests.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
