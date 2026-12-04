import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useClassSections } from '../../hooks/useClassSections.js';
import { useTeachers } from '../../hooks/useTeachers.js';
import { localDay } from '../../utils/intl.js';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Input.jsx';
import { SelectField, SelectItem } from '../ui/SelectField.jsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog.jsx';

// A demo class or a makeup lecture that is not in the weekly timetable.
export default function OneOffSessionDialog({ onClose, onDone }) {
  const { t } = useTranslation();
  const { sections } = useClassSections();
  const { staff } = useTeachers();
  const { data: subjects = [] } = useQuery({
    queryKey: ['subjects'],
    queryFn: () => api.get('/academic/subjects').then((r) => r.data),
  });
  const [form, setForm] = useState({
    kind: 'makeup',
    sectionId: '',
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

  const create = useMutation({
    mutationFn: () =>
      api
        .post('/academic/sessions', { ...form, topic: form.topic || undefined })
        .then((r) => r.data),
    onSuccess: () => {
      onDone();
      onClose();
    },
    onError: (err) => setError(err.response?.data?.error || t('academic.sessions.saveFailed')),
  });

  const ready =
    form.sectionId && form.subjectId && form.teacherId && form.startTime && form.endTime;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('academic.sessions.oneOffTitle')}</DialogTitle>
        </DialogHeader>
        <form
          id="one-off-session-form"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <SelectField
            label={t('academic.sessions.type')}
            value={form.kind}
            onValueChange={set('kind')}
          >
            <SelectItem value="makeup">{t('academic.sessions.kind.makeup')}</SelectItem>
            <SelectItem value="demo">{t('academic.sessions.kind.demo')}</SelectItem>
          </SelectField>
          <SelectField
            label={t('academic.sessions.batch')}
            value={form.sectionId}
            onValueChange={set('sectionId')}
            placeholder={t('academic.sessions.pickBatch')}
          >
            {sections.map((s) => (
              <SelectItem key={s._id} value={s._id}>
                {s.label}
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
          <Button type="submit" form="one-off-session-form" disabled={create.isPending || !ready}>
            {create.isPending ? t('common.saving') : t('academic.timetable.add')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
