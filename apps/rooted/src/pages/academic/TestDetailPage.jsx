import { useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import { useCentreProfile } from '../../hooks/useCentreProfile.js';
import { Badge } from '../../components/ui/Badge.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { EmptyState } from '../../components/ui/EmptyState.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { formatDate } from '../../utils/intl.js';
import { applyPaste, parseCell, parsePaste, rowsToEntries } from '../../utils/testGrid.js';

const fmt = (n) => (n === null || n === undefined ? '-' : String(Math.round(n * 100) / 100));

function toGridRows(rows, sections) {
  return rows.map((r) => ({
    studentId: r.studentId,
    name: `${r.firstName} ${r.lastName}`,
    admissionNo: r.admissionNo,
    absent: r.absent,
    cells: sections.map((s) => {
      const m = r.marks.find((x) => x.sectionKey === s.key);
      return m ? String(m.marks) : '';
    }),
    remark: r.remark ?? '',
  }));
}

// The entry grid (R28): one row per learner, one column per section. Paste a block from a
// spreadsheet into any cell; Enter / arrow keys move between rows; absent is its own box.
function EntryGrid({ test, rows, onSaved }) {
  const { t } = useTranslation();
  const gridRef = useRef(null);
  const [grid, setGrid] = useState(() => toGridRows(rows, test.sections));
  const [notice, setNotice] = useState({ kind: '', text: '' });
  const nm = {
    helper: Boolean(test.negativeMarking?.enabled),
    perCorrect: test.negativeMarking?.perCorrect,
    perWrong: test.negativeMarking?.perWrong,
  };

  const update = (index, patch) => {
    setNotice({ kind: '', text: '' });
    setGrid((g) => g.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const focusCell = (row, col) =>
    gridRef.current?.querySelector(`[data-cell="${row}-${col}"]`)?.focus();

  function onCellKeyDown(e, row, col) {
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      focusCell(row + 1, col);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusCell(row - 1, col);
    }
  }

  function onCellPaste(e, row, col) {
    const matrix = parsePaste(e.clipboardData.getData('text'));
    // A single value pastes like typing; a block fills from this cell downwards and across.
    if (matrix.length === 0 || (matrix.length === 1 && matrix[0].length === 1)) return;
    e.preventDefault();
    setNotice({ kind: '', text: '' });
    setGrid((g) => {
      const cells = applyPaste(
        g.map((r) => r.cells),
        { row, col },
        matrix
      );
      return g.map((r, i) => ({ ...r, cells: cells[i] }));
    });
  }

  const save = useMutation({
    mutationFn: (entries) =>
      api.put(`/academic/tests/${test._id}/results`, { entries }).then((r) => r.data),
    onSuccess: (result) => {
      setNotice({ kind: 'ok', text: t('academic.tests.saved', { n: result.saved }) });
      onSaved();
    },
    onError: (err) =>
      setNotice({
        kind: 'error',
        text: err.response?.data?.error || t('academic.tests.saveFailed'),
      }),
  });

  function submit() {
    const { entries, errors } = rowsToEntries(grid, test.sections, nm);
    if (errors.length > 0) {
      const row = grid.find((r) => r.studentId === errors[0].studentId);
      setNotice({
        kind: 'error',
        text: t('academic.tests.badCell', { name: row?.name, count: errors.length }),
      });
      return;
    }
    if (entries.length === 0) {
      setNotice({ kind: 'error', text: t('academic.tests.nothingToSave') });
      return;
    }
    save.mutate(entries);
  }

  const totalOf = (r) =>
    test.sections.reduce((sum, _s, col) => sum + (parseCell(r.cells[col], nm).value ?? 0), 0);

  return (
    <section className="flex flex-col gap-3" data-testid="entry-grid">
      <p className="text-sm text-muted-foreground">{t('academic.tests.gridHint')}</p>
      {nm.helper && (
        <p className="text-xs text-muted-foreground">
          {t('academic.tests.countsHint', { correct: nm.perCorrect, wrong: nm.perWrong })}
        </p>
      )}
      <div className="overflow-x-auto rounded-lg border border-border" ref={gridRef}>
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2">{t('academic.tests.learner')}</th>
              <th className="px-3 py-2">{t('academic.tests.absent')}</th>
              {test.sections.map((s) => (
                <th key={s.key} className="px-3 py-2">
                  {s.name} <span className="font-normal">/ {s.maxMarks}</span>
                </th>
              ))}
              <th className="px-3 py-2">{t('academic.tests.total')}</th>
              <th className="px-3 py-2">{t('academic.tests.remark')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {grid.map((r, row) => (
              <tr key={r.studentId} data-testid="grid-row">
                <td className="px-3 py-1.5">
                  <p className="font-medium">{r.name}</p>
                  <p className="font-mono text-xs text-muted-foreground">{r.admissionNo}</p>
                </td>
                <td className="px-3 py-1.5">
                  <input
                    type="checkbox"
                    checked={r.absent}
                    onChange={(e) => update(row, { absent: e.target.checked })}
                    aria-label={t('academic.tests.absentFor', { name: r.name })}
                  />
                </td>
                {test.sections.map((s, col) => (
                  <td key={s.key} className="px-3 py-1.5">
                    <input
                      data-cell={`${row}-${col}`}
                      inputMode="decimal"
                      disabled={r.absent}
                      value={r.absent ? '' : r.cells[col]}
                      aria-label={`${r.name} ${s.name}`}
                      aria-invalid={parseCell(r.cells[col], nm).error ? true : undefined}
                      onChange={(e) =>
                        update(row, {
                          cells: r.cells.map((c, j) => (j === col ? e.target.value : c)),
                        })
                      }
                      onKeyDown={(e) => onCellKeyDown(e, row, col)}
                      onPaste={(e) => onCellPaste(e, row, col)}
                      className="h-8 w-20 rounded-md border border-input bg-transparent px-2 text-sm aria-invalid:border-destructive disabled:opacity-40"
                    />
                  </td>
                ))}
                <td className="px-3 py-1.5 font-medium">{r.absent ? '-' : fmt(totalOf(r))}</td>
                <td className="px-3 py-1.5">
                  <input
                    value={r.remark}
                    maxLength={300}
                    aria-label={`${r.name} ${t('academic.tests.remark')}`}
                    onChange={(e) => update(row, { remark: e.target.value })}
                    className="h-8 w-44 rounded-md border border-input bg-transparent px-2 text-sm"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {notice.text && (
        <p
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={
            notice.kind === 'error' ? 'text-sm text-destructive' : 'text-sm text-green-700'
          }
          data-testid="grid-notice"
        >
          {notice.text}
        </p>
      )}
      <div>
        <Button onClick={submit} disabled={save.isPending} data-testid="save-marks">
          {save.isPending ? t('common.saving') : t('academic.tests.saveMarks')}
        </Button>
      </div>
    </section>
  );
}

function ResultsTable({ test, rows, ranking }) {
  const { t } = useTranslation();
  return (
    <div className="overflow-x-auto rounded-lg border border-border" data-testid="results-table">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2">{t('academic.tests.learner')}</th>
            {test.sections.map((s) => (
              <th key={s.key} className="px-3 py-2">
                {s.name}
              </th>
            ))}
            <th className="px-3 py-2">{t('academic.tests.total')}</th>
            {ranking && <th className="px-3 py-2">{t('academic.tests.rank')}</th>}
            {ranking && <th className="px-3 py-2">{t('academic.tests.percentile')}</th>}
            <th className="px-3 py-2">{t('academic.tests.remark')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r) => (
            <tr key={r.studentId}>
              <td className="px-3 py-1.5 font-medium">
                {r.firstName} {r.lastName}
              </td>
              {test.sections.map((s) => (
                <td key={s.key} className="px-3 py-1.5">
                  {r.absent ? '' : fmt(r.marks.find((m) => m.sectionKey === s.key)?.marks)}
                </td>
              ))}
              <td className="px-3 py-1.5">
                {r.absent ? (
                  <Badge variant="outline">{t('academic.tests.absent')}</Badge>
                ) : (
                  fmt(r.total)
                )}
              </td>
              {ranking && <td className="px-3 py-1.5">{r.rank ?? '-'}</td>}
              {ranking && <td className="px-3 py-1.5">{r.percentile ?? '-'}</td>}
              <td className="px-3 py-1.5 text-muted-foreground">{r.remark ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SummaryPanel({ summary }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-2" data-testid="test-summary">
      <h2 className="text-sm font-semibold">{t('academic.tests.summaryTitle')}</h2>
      <div className="flex flex-wrap gap-2">
        {summary.sectionAverages.map((s) => (
          <Badge key={s.key} variant="outline">
            {s.name}: {fmt(s.average)} / {s.maxMarks}
          </Badge>
        ))}
        <Badge variant="outline">
          {t('academic.tests.averageTotal', { avg: fmt(summary.average), max: summary.maxTotal })}
        </Badge>
      </div>
      {summary.absent.length > 0 && (
        <p className="text-sm text-muted-foreground" data-testid="absent-list">
          {t('academic.tests.absentList', {
            names: summary.absent.map((a) => `${a.firstName} ${a.lastName}`).join(', '),
          })}
        </p>
      )}
    </section>
  );
}

function Leaderboard({ board }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-2" data-testid="leaderboard">
      <h2 className="text-sm font-semibold">{t('academic.tests.leaderboardTitle')}</h2>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2">{t('academic.tests.rank')}</th>
              <th className="px-3 py-2">{t('academic.tests.learner')}</th>
              <th className="px-3 py-2">{t('academic.tests.total')}</th>
              <th className="px-3 py-2">{t('academic.tests.percentile')}</th>
              <th className="px-3 py-2">{t('academic.tests.weakest')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {board.rows.map((r) => (
              <tr key={r.studentId}>
                <td className="px-3 py-1.5 font-medium">{r.rank}</td>
                <td className="px-3 py-1.5">
                  {r.firstName} {r.lastName}
                </td>
                <td className="px-3 py-1.5">{fmt(r.total)}</td>
                <td className="px-3 py-1.5">{r.percentile}</td>
                <td className="px-3 py-1.5 text-muted-foreground">
                  {r.weakestSection?.name ?? '-'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function TestDetail({ id }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { has } = useCentreProfile();
  const permissions = user?.permissions ?? [];
  const canWrite = permissions.includes('grades:write');
  const canPublish = permissions.includes('grades:publish');
  const ranking = has('ranking');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');

  const { data, isError } = useQuery({
    queryKey: ['test', id],
    queryFn: () => api.get(`/academic/tests/${id}/results`).then((r) => r.data),
  });
  const { data: summary } = useQuery({
    queryKey: ['test-summary', id],
    queryFn: () => api.get(`/academic/tests/${id}/summary`).then((r) => r.data),
    enabled: Boolean(data),
  });
  const { data: board } = useQuery({
    queryKey: ['test-leaderboard', id],
    queryFn: () => api.get(`/academic/tests/${id}/leaderboard`).then((r) => r.data),
    enabled: Boolean(data) && ranking,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['test', id] });
    queryClient.invalidateQueries({ queryKey: ['test-summary', id] });
    queryClient.invalidateQueries({ queryKey: ['test-leaderboard', id] });
    queryClient.invalidateQueries({ queryKey: ['tests'] });
  };

  const flip = useMutation({
    mutationFn: (action) => api.post(`/academic/tests/${id}/${action}`).then((r) => r.data),
    onSuccess: () => {
      setConfirming(false);
      setError('');
      refresh();
    },
    onError: (err) => {
      setConfirming(false);
      setError(err.response?.data?.error || t('academic.tests.saveFailed'));
    },
  });

  if (isError) return <p className="text-sm text-destructive">{t('common.loadFailed')}</p>;
  if (!data) return null;
  const { test, rows } = data;
  const published = test.status === 'published';

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={test.title}
        description={`${formatDate(test.date)} · ${test.sections
          .map((s) => `${s.name} ${s.maxMarks}`)
          .join(' · ')}`}
        backTo="/academic/tests"
        backLabel={t('academic.tests.back')}
        action={
          canPublish && (
            <div className="flex items-center gap-2">
              <Badge variant={published ? 'success' : 'outline'} data-testid="test-status">
                {t(`academic.tests.status.${test.status}`)}
              </Badge>
              {!confirming && (
                <Button
                  variant={published ? 'outline' : 'default'}
                  onClick={() => setConfirming(true)}
                  data-testid={published ? 'unpublish-test' : 'publish-test'}
                >
                  {published ? t('academic.tests.unpublish') : t('academic.tests.publish')}
                </Button>
              )}
            </div>
          )
        }
      />

      {confirming && (
        <div
          role="alertdialog"
          className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3 sm:flex-row sm:items-center"
        >
          <p className="flex-1 text-sm">
            {published ? t('academic.tests.unpublishConfirm') : t('academic.tests.publishConfirm')}
          </p>
          <Button variant="outline" onClick={() => setConfirming(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            onClick={() => flip.mutate(published ? 'unpublish' : 'publish')}
            disabled={flip.isPending}
            data-testid="confirm-flip"
          >
            {t('common.confirm')}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {rows.length === 0 ? (
        <EmptyState title={t('academic.tests.noLearners')} />
      ) : !published && canWrite ? (
        <EntryGrid key={test.updatedAt} test={test} rows={rows} onSaved={refresh} />
      ) : (
        <ResultsTable test={test} rows={rows} ranking={ranking} />
      )}

      {summary && <SummaryPanel summary={summary} />}
      {ranking && board && <Leaderboard board={board} />}
    </div>
  );
}

export default function TestDetailPage() {
  const { id } = useParams();
  return <TestDetail key={id} id={id} />;
}
