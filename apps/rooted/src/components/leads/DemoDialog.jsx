import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useClassSections } from '../../hooks/useClassSections.js';
import { useTeachers } from '../../hooks/useTeachers.js';
import { localDay } from '../../utils/intl.js';
import { apiError } from '../../utils/studyCenter.js';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Input.jsx';
import { SelectField, SelectItem } from '../ui/SelectField.jsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog.jsx';

// Schedules the demo (coaching) or trial (tuition) class of a lead: a one-off session of the
// lead's batch, linked to the lead, which moves to "scheduled".
export default function DemoDialog({ lead, term, onClose, onDone }) {
  const { t } = useTranslation();
  const { classes } = useClassSections();
  const { staff } = useTeachers();
  const { data: subjects = [] } = useQuery({
    queryKey: ['subjects'],
    queryFn: () => api.get('/academic/subjects').then((r) => r.data),
  });
  const [form, setForm] = useState({
    batchId: lead.batchId ?? '',
    subjectId: '',
    teacherId: '',
    date: localDay(),
    startTime: '',
    endTime: '',
    topic: '',
  });
  const [error, setError] = useState('');
  const set = (field) => (value) => setForm((f) => ({ ...f, [field]: value }));
  const onInput = (field) => (e) => set(field)(e.target.value);
  const termLabel = t(`leads.term.${term}`);

  const schedule = useMutation({
    mutationFn: () =>
      api
        .post(`/leads/${lead._id}/demo`, {
          ...form,
          batchId: form.batchId || undefined,
          topic: form.topic || undefined,
        })
        .then((r) => r.data),
    onSuccess: () => {
      onDone();
      onClose();
    },
    onError: (err) => setError(apiError(err, t('leads.demo.failed'))),
  });

  const ready =
    form.batchId && form.subjectId && form.teacherId && form.date && form.startTime && form.endTime;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('leads.demo.title', { term: termLabel })}</DialogTitle>
        </DialogHeader>
        <form
          id="lead-demo-form"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError('');
            schedule.mutate();
          }}
        >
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
          <SelectField
            label={t('common.subject')}
            value={form.subjectId}
            onValueChange={set('subjectId')}
            placeholder={t('academic.timetable.selectSubjectPlaceholder')}
          >
            {subjects.map((s) => (
              <SelectItem key={s._id} value={s._id}>
                {s.name}
              </SelectItem>
            ))}
          </SelectField>
          <SelectField
            label={t('academic.timetable.teacher')}
            value={form.teacherId}
            onValueChange={set('teacherId')}
            placeholder={t('academic.timetable.selectTeacherPlaceholder')}
          >
            {staff.map((s) => (
              <SelectItem key={s._id} value={s.userId}>
                {s.firstName} {s.lastName}
              </SelectItem>
            ))}
          </SelectField>
          <Input
            label={t('academic.sessions.date')}
            type="date"
            value={form.date}
            onChange={onInput('date')}
            required
          />
          <div className="flex gap-3">
            <Input
              label={t('academic.timetable.startTime')}
              type="time"
              value={form.startTime}
              onChange={onInput('startTime')}
              required
            />
            <Input
              label={t('academic.timetable.endTime')}
              type="time"
              value={form.endTime}
              onChange={onInput('endTime')}
              required
            />
          </div>
          <Input
            label={t('academic.sessions.topic')}
            value={form.topic}
            onChange={onInput('topic')}
            maxLength={200}
          />
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="lead-demo-form" disabled={schedule.isPending || !ready}>
            {schedule.isPending ? t('common.saving') : t('leads.demo.submit', { term: termLabel })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
