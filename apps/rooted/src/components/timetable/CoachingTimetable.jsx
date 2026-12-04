import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import { useClassSections } from '../../hooks/useClassSections.js';
import { useTeachers } from '../../hooks/useTeachers.js';
import { clock12 } from '../../utils/sessionWeek.js';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Input.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { PageHeader } from '../ui/PageHeader.jsx';
import { SelectField, SelectItem } from '../ui/SelectField.jsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog.jsx';

// Monday first; dayOfWeek is 0 = Sunday.
const DAYS = [
  { n: 1, key: 'monday' },
  { n: 2, key: 'tuesday' },
  { n: 3, key: 'wednesday' },
  { n: 4, key: 'thursday' },
  { n: 5, key: 'friday' },
  { n: 6, key: 'saturday' },
  { n: 0, key: 'sunday' },
];
const EMPTY = { teacherId: '', subjectId: '', startTime: '', endTime: '', room: '' };

function LectureDialog({ day, entry, sectionId, yearId, onClose }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { staff } = useTeachers();
  const { data: subjects = [] } = useQuery({
    queryKey: ['subjects'],
    queryFn: () => api.get('/academic/subjects').then((r) => r.data),
  });
  const idOf = (v) => v?._id ?? v;
  const [form, setForm] = useState(() =>
    entry
      ? {
          teacherId: idOf(entry.teacherId),
          subjectId: idOf(entry.subjectId),
          startTime: entry.startTime,
          endTime: entry.endTime,
          room: entry.room ?? '',
        }
      : EMPTY
  );
  const [error, setError] = useState('');
  const set = (field) => (value) => setForm((f) => ({ ...f, [field]: value }));

  const save = useMutation({
    mutationFn: () => {
      // No period number: the server derives it from the start time.
      const body = {
        academicYearId: yearId,
        sectionId,
        dayOfWeek: day.n,
        teacherId: form.teacherId,
        subjectId: form.subjectId,
        startTime: form.startTime,
        endTime: form.endTime,
        room: form.room || undefined,
      };
      return entry
        ? api.put(`/academic/timetable/${entry._id}`, body).then((r) => r.data)
        : api.post('/academic/timetable', body).then((r) => r.data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['timetable', sectionId, yearId] });
      onClose();
    },
    onError: (err) => setError(err.response?.data?.error || t('academic.timetable.addEntryFailed')),
  });

  const dayLabel = t(`common.weekdays.${day.key}`);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t(
              entry ? 'academic.timetable.editLectureTitle' : 'academic.timetable.addLectureTitle',
              {
                day: dayLabel,
              }
            )}
          </DialogTitle>
        </DialogHeader>
        <form
          id="lecture-form"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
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
          <div className="flex gap-3">
            <Input
              label={t('academic.timetable.startTime')}
              type="time"
              value={form.startTime}
              onChange={(e) => set('startTime')(e.target.value)}
              required
            />
            <Input
              label={t('academic.timetable.endTime')}
              type="time"
              value={form.endTime}
              onChange={(e) => set('endTime')(e.target.value)}
              required
            />
          </div>
          <Input
            label={t('academic.timetable.roomOptional')}
            value={form.room}
            onChange={(e) => set('room')(e.target.value)}
            placeholder={t('academic.timetable.roomPlaceholder')}
          />
          {error && (
            <p role="alert" className="text-sm text-destructive">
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
            form="lecture-form"
            disabled={save.isPending || !form.subjectId || !form.teacherId}
          >
            {save.isPending
              ? t('common.saving')
              : entry
                ? t('common.save')
                : t('academic.timetable.add')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// The weekly pattern of a coaching or tuition batch: lectures at times, no periods. Dated
// sessions are generated from it on the Class sessions page.
export default function CoachingTimetable() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = (user?.permissions ?? []).includes('tenant:admin');
  const { sections } = useClassSections();
  const [sectionId, setSectionId] = useState('');
  const [editing, setEditing] = useState(null);

  const { data: years = [] } = useQuery({
    queryKey: ['academic-years'],
    queryFn: () => api.get('/academic/years').then((r) => r.data),
  });
  const year = years.find((y) => y.isActive) ?? years[0];
  const yearId = year?._id;

  const { data: timetable = [] } = useQuery({
    queryKey: ['timetable', sectionId, yearId],
    queryFn: () =>
      api.get(`/academic/timetable?sectionId=${sectionId}&yearId=${yearId}`).then((r) => r.data),
    enabled: Boolean(sectionId && yearId),
  });
  const { data: subjects = [] } = useQuery({
    queryKey: ['subjects'],
    queryFn: () => api.get('/academic/subjects').then((r) => r.data),
  });
  const subjectName = (e) => e.subjectId?.name ?? subjects.find((s) => s._id === e.subjectId)?.name;
  const teacherName = (e) =>
    e.teacher ? `${e.teacher.firstName} ${e.teacher.lastName}` : t('academic.timetable.noTeacher');

  const remove = useMutation({
    mutationFn: (id) => api.delete(`/academic/timetable/${id}`).then((r) => r.data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['timetable', sectionId, yearId] }),
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('academic.timetable.lecturesTitle')}
        description={t('academic.timetable.coachingHint')}
      />
      <div className="max-w-xs">
        <SelectField
          label={t('academic.sessions.batch')}
          value={sectionId}
          onValueChange={setSectionId}
          placeholder={t('academic.sessions.pickBatch')}
        >
          {sections.map((s) => (
            <SelectItem key={s._id} value={s._id}>
              {s.label}
            </SelectItem>
          ))}
        </SelectField>
      </div>

      {!sectionId && sections.length > 0 && (
        <p className="text-sm text-muted-foreground">{t('academic.sessions.pickBatchPrompt')}</p>
      )}

      {sectionId && yearId && (
        <div className="flex flex-col gap-4">
          {DAYS.map((day) => {
            const slots = timetable
              .filter((e) => e.dayOfWeek === day.n)
              .sort((a, b) => a.startTime.localeCompare(b.startTime));
            return (
              <section key={day.n} className="flex flex-col gap-2" data-testid={`day-${day.key}`}>
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold">{t(`common.weekdays.${day.key}`)}</h2>
                  {isAdmin && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setEditing({ day })}
                      aria-label={t('academic.timetable.addLectureTitle', {
                        day: t(`common.weekdays.${day.key}`),
                      })}
                    >
                      {t('academic.timetable.addLecture')}
                    </Button>
                  )}
                </div>
                {slots.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t('academic.timetable.noLecturesDay')}
                  </p>
                ) : (
                  <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
                    {slots.map((e) => (
                      <div
                        key={e._id}
                        className="flex items-center justify-between gap-2 p-3"
                        data-testid="lecture-row"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium">{subjectName(e)}</p>
                          <p className="text-xs text-muted-foreground">
                            {clock12(e.startTime)} - {clock12(e.endTime)} · {teacherName(e)}
                            {e.room ? ` · ${e.room}` : ''}
                          </p>
                        </div>
                        {isAdmin && (
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setEditing({ day, entry: e })}
                            >
                              {t('common.edit')}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => remove.mutate(e._id)}
                              disabled={remove.isPending}
                            >
                              {t('academic.timetable.removeLecture')}
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {sections.length === 0 && <EmptyState title={t('academic.sessions.noBatches')} />}

      {editing && (
        <LectureDialog
          key={`${editing.day.n}-${editing.entry?._id ?? 'new'}`}
          day={editing.day}
          entry={editing.entry}
          sectionId={sectionId}
          yearId={yearId}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
