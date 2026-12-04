import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';

// One learner's opt-out from the automatic parent alerts (TICKET-012 phase 5, R35). Checked
// means alerts go to the parents saved on the learner; unchecking stops all of them (absence,
// results, fee reminders, the monthly note) for this learner only.
export default function ParentAlertsToggle({ student, canWrite }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const on = !student.alertsOptOut;

  const save = useMutation({
    mutationFn: (alertsOptOut) =>
      api.patch(`/academic/students/${student._id}`, { alertsOptOut }).then((r) => r.data),
    onSuccess: () => {
      setError('');
      queryClient.invalidateQueries({ queryKey: ['student', student._id] });
    },
    onError: () => setError(t('academic.studentDetail.parentAlerts.saveFailed')),
  });

  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          data-testid="student-parent-alerts"
          checked={on}
          disabled={!canWrite || save.isPending}
          onChange={(e) => save.mutate(!e.target.checked)}
        />
        {t('academic.studentDetail.parentAlerts.label')}
      </label>
      <p className="text-xs text-muted-foreground">
        {t('academic.studentDetail.parentAlerts.hint')}
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
