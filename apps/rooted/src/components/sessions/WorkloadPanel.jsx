import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { localDay } from '../../utils/intl.js';
import { Input } from '../ui/Input.jsx';

// R25: lectures held and hours per teacher for a month. Counts only held lectures; no money.
export default function WorkloadPanel() {
  const { t } = useTranslation();
  const [month, setMonth] = useState(() => localDay().slice(0, 7));
  const { data, isLoading, isError } = useQuery({
    queryKey: ['session-workload', month],
    queryFn: () =>
      api.get('/academic/sessions/workload', { params: { month } }).then((r) => r.data),
    enabled: /^\d{4}-(0[1-9]|1[0-2])$/.test(month),
  });
  const teachers = data?.teachers ?? [];

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-sm font-semibold">{t('academic.sessions.workload.heading')}</h2>
        <div className="w-40">
          <Input
            label={t('academic.sessions.workload.month')}
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
        </div>
      </div>
      {isError && <p className="text-sm text-destructive">{t('common.loadFailed')}</p>}
      {!isLoading && !isError && teachers.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('academic.sessions.workload.empty')}</p>
      )}
      {teachers.length > 0 && (
        <table className="w-full text-sm" data-testid="workload-table">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="py-1 font-medium">{t('academic.timetable.teacher')}</th>
              <th className="py-1 font-medium">{t('academic.sessions.workload.held')}</th>
              <th className="py-1 font-medium">{t('academic.sessions.workload.hours')}</th>
              <th className="py-1 font-medium">{t('academic.sessions.batch')}</th>
            </tr>
          </thead>
          <tbody>
            {teachers.map((row) => (
              <tr key={row.teacherId} className="border-t border-border">
                <td className="py-1.5">{row.teacherName}</td>
                <td className="py-1.5">{row.held}</td>
                <td className="py-1.5">{row.hours}</td>
                <td className="py-1.5 text-muted-foreground">
                  {row.byBatch.map((b) => `${b.batchName} (${b.held})`).join(', ')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
