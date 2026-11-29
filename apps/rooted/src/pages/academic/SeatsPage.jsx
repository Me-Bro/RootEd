import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { Card, CardContent } from '../../components/ui/Card.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { Input } from '../../components/ui/Input.jsx';
import { Badge } from '../../components/ui/Badge.jsx';
import { SelectField, SelectItem } from '../../components/ui/SelectField.jsx';
import { DataTable, TableRow, TableCell } from '../../components/ui/DataTable.jsx';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../components/ui/alert-dialog.jsx';
import { cn } from '../../lib/utils.js';
import {
  apiError,
  filterSeats,
  groupSeatsByZone,
  nextSeatNumber,
  NO_ZONE,
  seatAddPreview,
  seatRunLabels,
  seatSummary,
  seatZones,
  skippedSummary,
} from '../../utils/studyCenter.js';

const ALL = 'all';

// Seat management: add one seat or a run of them, rename or re-zone a seat, and take
// a chair out of use. Each seat shows who holds it in which shift (holding a seat is
// the seat map's business). A held seat cannot be taken out of use: the button is off
// here and the API refuses it with the holder's name. Staff without students:write
// can look and filter but not change anything.
export default function SeatsPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canWrite = (user?.permissions ?? []).includes('students:write');

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // null = follow the data: open while there are no seats, closed once there are.
  const [adding, setAdding] = useState(null);
  const [mode, setMode] = useState('run');
  const [zone, setZone] = useState('');
  const [label, setLabel] = useState('');
  const [run, setRun] = useState({ prefix: '', count: '', start: '' });
  const [filters, setFilters] = useState({ search: '', zone: ALL, status: ALL });
  const [editing, setEditing] = useState(null);
  const [grouped, setGrouped] = useState(false);
  const [collapsed, setCollapsed] = useState([]);
  const [selected, setSelected] = useState([]);
  const [bulkZone, setBulkZone] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const seats = useQuery({
    queryKey: ['seats'],
    queryFn: () => api.get('/academic/seats', { params: { include: 'holds' } }).then((r) => r.data),
  });
  const rows = seats.data ?? [];
  const zones = seatZones(rows);
  const summary = seatSummary(rows);

  const addOpen = canWrite && (adding ?? (!seats.isLoading && rows.length === 0));

  // The run continues the numbering of its prefix until the user types a start.
  const startValue = run.start === '' ? String(nextSeatNumber(rows, run.prefix)) : run.start;
  const runLabels = seatRunLabels({ ...run, start: startValue });
  const preview =
    mode === 'one'
      ? seatAddPreview(label.trim() ? [label.trim()] : [], rows)
      : seatAddPreview(runLabels, rows);
  const runTooBig = mode === 'run' && Number(run.count) > 200;
  const canSubmit = preview.created > 0 && !runTooBig;

  const done = (message) => {
    setError('');
    setNotice(message);
    queryClient.invalidateQueries({ queryKey: ['seats'] });
    queryClient.invalidateQueries({ queryKey: ['seat-availability'] });
  };
  const failed = (err) => {
    setNotice('');
    setError(apiError(err, t('studyCenter.seats.failed')));
  };

  const add = useMutation({
    mutationFn: () =>
      mode === 'one'
        ? api.post('/academic/seats', {
            label: label.trim(),
            ...(zone.trim() ? { zone: zone.trim() } : {}),
          })
        : api
            .post('/academic/seats', {
              prefix: run.prefix,
              count: Number(run.count),
              start: Number(startValue),
              ...(zone.trim() ? { zone: zone.trim() } : {}),
            })
            .then((r) => r.data),
    onSuccess: (result) => {
      if (mode === 'one') {
        setLabel('');
        done(t('studyCenter.seats.added'));
      } else {
        setRun((r) => ({ ...r, count: '', start: '' }));
        done(t('studyCenter.seats.bulkResult', result));
      }
    },
    onError: failed,
  });

  const setActive = useMutation({
    mutationFn: ({ id, isActive }) => api.patch(`/academic/seats/${id}`, { isActive }),
    onSuccess: (_data, { seatLabel, isActive }) =>
      done(
        t(isActive ? 'studyCenter.seats.putBackDone' : 'studyCenter.seats.takeOutDone', {
          label: seatLabel,
        })
      ),
    onError: failed,
  });

  const save = useMutation({
    mutationFn: ({ id, body }) => api.patch(`/academic/seats/${id}`, body),
    onSuccess: () => {
      setEditing(null);
      done(t('studyCenter.seats.saved'));
    },
    onError: failed,
  });

  // Seats picked for a bulk action. Ids of seats that are gone (deleted, or not in a
  // refetched list) drop out here rather than being sent.
  const selectedIds = selected.filter((id) => rows.some((r) => r._id === id));

  const bulk = useMutation({
    mutationFn: ({ action, zone }) =>
      api
        .post('/academic/seats/bulk', {
          ids: selectedIds,
          action,
          ...(action === 'setZone' ? { zone: zone.trim() } : {}),
        })
        .then((r) => r.data),
    onSuccess: (result, { action }) => {
      const skipped = skippedSummary(result.skipped);
      const parts = [t(`studyCenter.seats.bulkDone.${action}`, { count: result.updated })];
      if (skipped.held.length) {
        parts.push(t('studyCenter.seats.skippedHeld', { labels: skipped.held.join(', ') }));
      }
      if (skipped.used.length) {
        parts.push(t('studyCenter.seats.skippedUsed', { labels: skipped.used.join(', ') }));
      }
      if (skipped.missing) {
        parts.push(t('studyCenter.seats.skippedMissing', { count: skipped.missing }));
      }
      setSelected([]);
      setBulkZone('');
      setConfirmDelete(false);
      done(parts.join(' '));
    },
    onError: (err) => {
      setConfirmDelete(false);
      failed(err);
    },
  });

  function saveEdit(seat) {
    const body = {};
    if (editing.label.trim() !== seat.label) body.label = editing.label.trim();
    if (editing.zone.trim() !== (seat.zone ?? '')) body.zone = editing.zone.trim();
    if (Object.keys(body).length === 0) return setEditing(null);
    save.mutate({ id: seat._id, body });
  }

  const shown = filterSeats(rows, {
    search: filters.search,
    zone: filters.zone === ALL ? '' : filters.zone,
    status: filters.status,
  });
  const groups = groupSeatsByZone(shown);
  const columns = 4 + (canWrite ? 2 : 0);
  const allShownSelected = shown.length > 0 && shown.every((r) => selectedIds.includes(r._id));
  const filtered = filters.search || filters.zone !== ALL || filters.status !== ALL;

  const renderRow = (seat) => {
    const isEditing = editing?.id === seat._id;
    return (
      <TableRow key={seat._id}>
        {canWrite && (
          <TableCell className="w-8">
            <input
              type="checkbox"
              aria-label={t('studyCenter.seats.selectSeat', { label: seat.label })}
              checked={selectedIds.includes(seat._id)}
              onChange={(e) =>
                setSelected((cur) =>
                  e.target.checked ? [...cur, seat._id] : cur.filter((id) => id !== seat._id)
                )
              }
            />
          </TableCell>
        )}
        <TableCell className="font-medium">
          {isEditing ? (
            <Input
              aria-label={t('studyCenter.seats.label')}
              maxLength={20}
              value={editing.label}
              onChange={(e) => setEditing((s) => ({ ...s, label: e.target.value }))}
            />
          ) : (
            seat.label
          )}
        </TableCell>
        <TableCell>
          {isEditing ? (
            <Input
              aria-label={t('studyCenter.seats.zoneColumn')}
              list="seat-zones"
              maxLength={40}
              value={editing.zone}
              onChange={(e) => setEditing((s) => ({ ...s, zone: e.target.value }))}
            />
          ) : (
            (seat.zone ?? '—')
          )}
        </TableCell>
        <TableCell data-testid={`holders-${seat.label}`}>
          {seat.holds?.length ? (
            <ul className="flex flex-col gap-0.5">
              {seat.holds.map((h) => (
                <li key={h.allocationId} className="text-sm">
                  {h.name}
                  {h.sectionName && (
                    <span className="text-xs text-muted-foreground"> · {h.sectionName}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </TableCell>
        <TableCell>
          <Badge variant={seat.isActive ? 'success' : 'secondary'}>
            {seat.isActive ? t('studyCenter.seats.inUse') : t('studyCenter.seats.outOfUse')}
          </Badge>
        </TableCell>
        {canWrite && (
          <TableCell className="text-right">
            <div className="flex justify-end gap-2">
              {isEditing ? (
                <>
                  <Button
                    size="sm"
                    disabled={!editing.label.trim() || save.isPending}
                    onClick={() => saveEdit(seat)}
                  >
                    {t('common.save')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
                    {t('common.cancel')}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t('studyCenter.seats.editSeat', { label: seat.label })}
                    onClick={() =>
                      setEditing({ id: seat._id, label: seat.label, zone: seat.zone ?? '' })
                    }
                  >
                    {t('common.edit')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t(
                      seat.isActive
                        ? 'studyCenter.seats.takeOutSeat'
                        : 'studyCenter.seats.putBackSeat',
                      { label: seat.label }
                    )}
                    disabled={
                      (seat.isActive && Boolean(seat.holds?.length)) ||
                      (setActive.isPending && setActive.variables?.id === seat._id)
                    }
                    title={
                      seat.isActive && seat.holds?.length
                        ? t('studyCenter.seats.heldNoTakeOut')
                        : undefined
                    }
                    onClick={() =>
                      setActive.mutate({
                        id: seat._id,
                        isActive: !seat.isActive,
                        seatLabel: seat.label,
                      })
                    }
                  >
                    {seat.isActive
                      ? t('studyCenter.seats.takeOut')
                      : t('studyCenter.seats.putBack')}
                  </Button>
                </>
              )}
            </div>
          </TableCell>
        )}
      </TableRow>
    );
  };

  const toggle = (value, text) => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === value}
      onClick={() => setMode(value)}
      className={cn(
        'rounded-md px-3 py-1 text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        mode === value ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'
      )}
    >
      {text}
    </button>
  );

  let previewText = '';
  if (mode === 'one') {
    if (preview.existing.length) {
      previewText = t('studyCenter.seats.previewExists', { label: label.trim() });
    } else if (label.trim()) {
      previewText = t('studyCenter.seats.previewOne', { label: label.trim() });
    }
  } else if (runTooBig) {
    previewText = t('studyCenter.seats.previewTooMany');
  } else if (runLabels.length) {
    previewText = t('studyCenter.seats.previewRun', {
      first: runLabels[0],
      last: runLabels[runLabels.length - 1],
      count: runLabels.length,
    });
    if (preview.existing.length) {
      previewText += ` ${t('studyCenter.seats.previewSkipped', { count: preview.existing.length })}`;
    }
  }
  const previewBad = runTooBig || (previewText && preview.created === 0);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('studyCenter.seats.title')}
        description={t('studyCenter.seats.description')}
        action={
          <div className="flex items-center gap-4">
            <Link
              to="/academic/seat-map"
              className="text-sm font-medium text-primary hover:underline"
            >
              {t('studyCenter.seats.openMap')}
            </Link>
            {canWrite && (
              <Button
                variant={addOpen ? 'outline' : 'default'}
                aria-expanded={addOpen}
                onClick={() => setAdding(!addOpen)}
              >
                {addOpen ? t('studyCenter.seats.closeAdd') : t('studyCenter.seats.addSeats')}
              </Button>
            )}
          </div>
        }
      />

      <datalist id="seat-zones">
        {zones.map((z) => (
          <option key={z} value={z} />
        ))}
      </datalist>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}

      {rows.length > 0 && (
        <ul
          className="flex flex-wrap gap-2"
          aria-label={t('studyCenter.seats.summary')}
          data-testid="seat-summary"
        >
          {[
            ['total', summary.total],
            ['active', summary.active],
            ['held', summary.held],
            ['free', summary.free],
            ['outOfUse', summary.outOfUse],
          ].map(([key, count]) => (
            <li key={key}>
              <Badge variant="secondary" data-testid={`summary-${key}`}>
                {t(`studyCenter.seats.chip.${key}`, { count })}
              </Badge>
            </li>
          ))}
        </ul>
      )}

      {addOpen && (
        <Card>
          <CardContent className="flex flex-col gap-4 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold">{t('studyCenter.seats.addSeats')}</h2>
              <div
                role="radiogroup"
                aria-label={t('studyCenter.seats.addSeats')}
                className="inline-flex gap-1 rounded-lg bg-muted p-1"
              >
                {toggle('one', t('studyCenter.seats.modeOne'))}
                {toggle('run', t('studyCenter.seats.modeRun'))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {mode === 'one' ? (
                <Input
                  id="seat-label"
                  className="col-span-2"
                  label={t('studyCenter.seats.label')}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
              ) : (
                <>
                  <Input
                    id="bulk-prefix"
                    label={t('studyCenter.seats.prefix')}
                    placeholder="A-"
                    maxLength={10}
                    value={run.prefix}
                    onChange={(e) => setRun((r) => ({ ...r, prefix: e.target.value }))}
                  />
                  <Input
                    id="bulk-count"
                    type="number"
                    min="1"
                    max="200"
                    label={t('studyCenter.seats.count')}
                    value={run.count}
                    onChange={(e) => setRun((r) => ({ ...r, count: e.target.value }))}
                  />
                  <Input
                    id="bulk-start"
                    type="number"
                    min="0"
                    label={t('studyCenter.seats.start')}
                    value={startValue}
                    onChange={(e) => setRun((r) => ({ ...r, start: e.target.value }))}
                  />
                </>
              )}
              <Input
                id="seat-zone"
                list="seat-zones"
                maxLength={40}
                label={t('studyCenter.seats.zone')}
                value={zone}
                onChange={(e) => setZone(e.target.value)}
              />
            </div>

            <p
              data-testid="seat-preview"
              className={cn(
                'min-h-5 text-xs',
                previewBad ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              {previewText ||
                t(mode === 'one' ? 'studyCenter.seats.hintOne' : 'studyCenter.seats.hintRun')}
            </p>

            <div>
              <Button disabled={!canSubmit || add.isPending} onClick={() => add.mutate()}>
                {mode === 'one' ? t('studyCenter.seats.add') : t('studyCenter.seats.addSeats')}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {rows.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Input
            id="seat-search"
            type="search"
            label={t('studyCenter.seats.search')}
            value={filters.search}
            onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
          />
          <SelectField
            label={t('studyCenter.seats.filterZone')}
            value={filters.zone}
            onValueChange={(v) => setFilters((f) => ({ ...f, zone: v }))}
          >
            <SelectItem value={ALL}>{t('studyCenter.seats.allZones')}</SelectItem>
            <SelectItem value={NO_ZONE}>{t('studyCenter.seats.noZone')}</SelectItem>
            {zones.map((z) => (
              <SelectItem key={z} value={z}>
                {z}
              </SelectItem>
            ))}
          </SelectField>
          <SelectField
            label={t('common.status')}
            value={filters.status}
            onValueChange={(v) => setFilters((f) => ({ ...f, status: v }))}
          >
            <SelectItem value={ALL}>{t('studyCenter.seats.allStatuses')}</SelectItem>
            <SelectItem value="active">{t('studyCenter.seats.inUse')}</SelectItem>
            <SelectItem value="held">{t('studyCenter.seats.filterHeld')}</SelectItem>
            <SelectItem value="free">{t('studyCenter.seats.filterFree')}</SelectItem>
            <SelectItem value="inactive">{t('studyCenter.seats.outOfUse')}</SelectItem>
          </SelectField>
        </div>
      )}

      {rows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground" data-testid="seat-count">
            {t('studyCenter.seats.shownCount', { shown: shown.length, total: rows.length })}
          </p>
          {canWrite && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={allShownSelected}
                onChange={(e) =>
                  setSelected((cur) =>
                    e.target.checked
                      ? [...new Set([...cur, ...shown.map((r) => r._id)])]
                      : cur.filter((id) => !shown.some((r) => r._id === id))
                  )
                }
              />
              {t('studyCenter.seats.selectAll')}
            </label>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={grouped}
              onChange={(e) => setGrouped(e.target.checked)}
            />
            {t('studyCenter.seats.groupByZone')}
          </label>
        </div>
      )}

      {canWrite && selectedIds.length > 0 && (
        <Card>
          <CardContent
            className="flex flex-wrap items-end gap-3 pt-4"
            role="group"
            aria-label={t('studyCenter.seats.bulkBar')}
          >
            <p className="self-center text-sm font-medium" data-testid="selected-count">
              {t('studyCenter.seats.selectedCount', { count: selectedIds.length })}
            </p>
            <Button
              variant="outline"
              disabled={bulk.isPending}
              onClick={() => bulk.mutate({ action: 'deactivate' })}
            >
              {t('studyCenter.seats.takeOut')}
            </Button>
            <Button
              variant="outline"
              disabled={bulk.isPending}
              onClick={() => bulk.mutate({ action: 'activate' })}
            >
              {t('studyCenter.seats.putBack')}
            </Button>
            <div className="flex items-end gap-2">
              <Input
                id="bulk-zone-value"
                list="seat-zones"
                maxLength={40}
                label={t('studyCenter.seats.bulkZoneLabel')}
                placeholder={t('studyCenter.seats.bulkZoneHint')}
                value={bulkZone}
                onChange={(e) => setBulkZone(e.target.value)}
              />
              <Button
                variant="outline"
                disabled={bulk.isPending}
                onClick={() => bulk.mutate({ action: 'setZone', zone: bulkZone })}
              >
                {t('studyCenter.seats.applyZone')}
              </Button>
            </div>
            <Button
              variant="outline"
              className="text-destructive"
              disabled={bulk.isPending}
              onClick={() => setConfirmDelete(true)}
            >
              {t('studyCenter.seats.delete')}
            </Button>
            <Button variant="outline" onClick={() => setSelected([])}>
              {t('studyCenter.seats.clearSelection')}
            </Button>
          </CardContent>
        </Card>
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('studyCenter.seats.confirmDeleteTitle', { count: selectedIds.length })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('studyCenter.seats.confirmDeleteBody')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={bulk.isPending}
              onClick={() => bulk.mutate({ action: 'delete' })}
            >
              {t('studyCenter.seats.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DataTable
        headers={[
          ...(canWrite ? [t('studyCenter.seats.select')] : []),
          t('studyCenter.seats.label'),
          t('studyCenter.seats.zoneColumn'),
          t('studyCenter.seats.heldBy'),
          t('common.status'),
          ...(canWrite ? [''] : []),
        ]}
        isLoading={seats.isLoading}
        isError={seats.isError}
        onRetry={() => seats.refetch()}
        isEmpty={!seats.isLoading && !seats.isError && shown.length === 0}
        emptyMessage={filtered ? t('studyCenter.seats.noMatch') : t('studyCenter.seats.empty')}
      >
        {grouped
          ? groups.map((group) => {
              const key = group.zone ?? NO_ZONE;
              const open = !collapsed.includes(key);
              return (
                <Fragment key={key}>
                  <TableRow className="bg-muted/30 hover:bg-muted/30">
                    <TableCell colSpan={columns} className="py-2">
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() =>
                          setCollapsed((c) => (open ? [...c, key] : c.filter((k) => k !== key)))
                        }
                        className="flex w-full items-center gap-2 text-left text-sm font-semibold focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                      >
                        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
                        {group.zone ?? t('studyCenter.seats.noZone')}
                        <span className="text-xs font-normal text-muted-foreground">
                          {t('studyCenter.seats.zoneSeatCount', { count: group.seats.length })}
                        </span>
                      </button>
                    </TableCell>
                  </TableRow>
                  {open && group.seats.map(renderRow)}
                </Fragment>
              );
            })
          : shown.map(renderRow)}
      </DataTable>
    </div>
  );
}
