import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { allowedNextStages } from '@rooted/shared/utils';
import api from '@/lib/api.js';
import { useAuth } from '@/contexts/useAuth.js';
import { hasPermission } from '@/lib/access.js';
import { fmtDate, fullName, matchesQuery } from '@/lib/format.js';
import { downloadCsv } from '@/lib/csv.js';
import { useBatch } from '@/hooks/useBatch.js';
import { BatchGate, BatchPicker } from '@/components/BatchPicker.jsx';
import { TableTools } from '@/components/TableTools.jsx';
import { PageHeader } from '@/components/ui/PageHeader.jsx';
import { Button } from '@/components/ui/Button.jsx';
import { Input, Select } from '@/components/ui/Input.jsx';
import { Badge } from '@/components/ui/Badge.jsx';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card.jsx';
import { EmptyState, ErrorNote, ListSkeleton } from '@/components/ui/Feedback.jsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table.jsx';

const STAGE_VARIANT = {
  applied: 'default',
  interviewed: 'info',
  offered: 'warning',
  joined: 'success',
  rejected: 'danger',
  withdrawn: 'danger',
};

function EmployerSection({ employers, canWrite, onChanged }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const add = useMutation({
    mutationFn: () => api.post('/training/employers', { name }),
    onSuccess: () => {
      setName('');
      onChanged();
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{t('training.placement.employers')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {employers.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('training.placement.noEmployers')}</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {employers.map((e) => (
              <li key={e._id}>
                <Badge variant="info">{e.name}</Badge>
              </li>
            ))}
          </ul>
        )}
        {canWrite && (
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate();
            }}
          >
            <div className="w-64">
              <Input
                label={t('training.placement.employerName')}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
            <Button type="submit" variant="outline" disabled={add.isPending}>
              {t('training.placement.addEmployer')}
            </Button>
          </form>
        )}
        {add.error && <ErrorNote error={add.error} />}
      </CardContent>
    </Card>
  );
}

function NewApplicationForm({ roster, employers, termId, onCreated }) {
  const { t } = useTranslation();
  const [studentId, setStudentId] = useState('');
  const [employerId, setEmployerId] = useState('');
  const [role, setRole] = useState('');
  const chosen = (roster.find((r) => r.student._id === studentId) ?? roster[0])?.student;
  const agreed = Boolean(chosen?.placementConsent?.granted);

  const create = useMutation({
    mutationFn: () =>
      api.post('/training/placements', {
        studentId: chosen._id,
        employerId: employerId || employers[0]?._id,
        termId,
        role,
      }),
    onSuccess: () => {
      setRole('');
      onCreated();
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{t('training.placement.newApplication')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-3 sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Select
            label={t('training.common.student')}
            value={chosen?._id ?? ''}
            onChange={(e) => setStudentId(e.target.value)}
          >
            {roster.map(({ student }) => (
              <option key={student._id} value={student._id}>
                {student.placementConsent?.granted
                  ? fullName(student)
                  : t('training.placement.noConsentOption', { name: fullName(student) })}
              </option>
            ))}
          </Select>
          <Select
            label={t('training.placement.employer')}
            value={employerId || employers[0]?._id || ''}
            onChange={(e) => setEmployerId(e.target.value)}
          >
            {employers.map((e) => (
              <option key={e._id} value={e._id}>
                {e.name}
              </option>
            ))}
          </Select>
          <Input
            label={t('training.placement.role')}
            value={role}
            onChange={(e) => setRole(e.target.value)}
            required
          />
          <div className="flex items-end">
            <Button type="submit" disabled={create.isPending || !agreed || !employers.length}>
              {t('training.placement.addApplication')}
            </Button>
          </div>
        </form>
        {chosen && !agreed && (
          <p className="mt-3 text-sm text-muted-foreground" role="status">
            {t('training.placement.needsConsent', { name: fullName(chosen) })}
          </p>
        )}
        {create.error && <ErrorNote error={create.error} />}
      </CardContent>
    </Card>
  );
}

/** An application already made goes on after a withdrawal, but staff must know before sharing. */
function ConsentWithdrawn({ student }) {
  const { t } = useTranslation();
  if (student?.placementConsent?.granted !== false) return null;
  return (
    <span className="ml-2">
      <Badge variant="danger">{t('training.placement.consentWithdrawn')}</Badge>
    </span>
  );
}

function ApplicationRow({ application, canWrite, onChanged }) {
  const { t, i18n } = useTranslation();
  const next = allowedNextStages(application.stage);
  const [target, setTarget] = useState('');
  const move = useMutation({
    mutationFn: () =>
      api.patch(`/training/placements/${application._id}`, { stage: target || next[0] }),
    onSuccess: () => {
      setTarget('');
      onChanged();
    },
  });
  const who = fullName(application.student);

  return (
    <TableRow data-testid={`application-${application.student?.admissionNo}-${application.role}`}>
      <TableCell className="font-medium">
        {who}
        <ConsentWithdrawn student={application.student} />
      </TableCell>
      <TableCell>{application.employer?.name ?? '—'}</TableCell>
      <TableCell>{application.role}</TableCell>
      <TableCell>
        <Badge variant={STAGE_VARIANT[application.stage]}>
          {t(`training.stage.${application.stage}`)}
        </Badge>
      </TableCell>
      <TableCell className="text-xs text-muted-foreground">
        {fmtDate(application.appliedAt, i18n.language)}
      </TableCell>
      <TableCell>
        {canWrite && next.length > 0 && (
          <div className="flex items-center gap-2">
            <select
              aria-label={t('training.placement.moveFor', { name: who })}
              className="h-8 rounded-lg border border-input bg-card px-2 text-sm"
              value={target || next[0]}
              onChange={(e) => setTarget(e.target.value)}
            >
              {next.map((stage) => (
                <option key={stage} value={stage}>
                  {t(`training.stage.${stage}`)}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="outline"
              disabled={move.isPending}
              onClick={() => move.mutate()}
              aria-label={t('training.placement.moveButtonFor', { name: who })}
            >
              {t('training.placement.move')}
            </Button>
          </div>
        )}
        {move.error && (
          <p role="alert" className="mt-1 text-xs text-destructive">
            {move.error.response?.data?.error ?? t('common.error')}
          </p>
        )}
      </TableCell>
    </TableRow>
  );
}

/**
 * Applications recorded before they belonged to a programme run. They are in no batch report,
 * so they are shown apart, with the run picked above offered as the one to assign.
 */
function UnassignedApplications({ applications, terms, defaultTermId, canWrite, onChanged }) {
  const { t, i18n } = useTranslation();
  const [chosen, setChosen] = useState({});
  const assign = useMutation({
    mutationFn: ({ id, termId }) => api.put(`/training/placements/${id}/term`, { termId }),
    onSuccess: onChanged,
  });

  return (
    <Card data-testid="unassigned-applications">
      <CardHeader>
        <CardTitle as="h2">{t('training.placement.noRun')}</CardTitle>
        <p className="text-sm text-muted-foreground">{t('training.placement.noRunHint')}</p>
      </CardHeader>
      <CardContent>
        {assign.error && <ErrorNote error={assign.error} />}
        <ul className="flex flex-col gap-3">
          {applications.map((a) => {
            const name = fullName(a.student);
            const termId = chosen[a._id] ?? defaultTermId;
            return (
              <li key={a._id} className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{name}</span>
                <ConsentWithdrawn student={a.student} />
                <span>{a.employer?.name ?? '—'}</span>
                <span className="text-muted-foreground">{a.role}</span>
                <Badge variant={STAGE_VARIANT[a.stage]}>{t(`training.stage.${a.stage}`)}</Badge>
                <span className="text-xs text-muted-foreground">
                  {fmtDate(a.appliedAt, i18n.language)}
                </span>
                {canWrite && (
                  <span className="flex items-center gap-2">
                    <select
                      aria-label={t('training.placement.runFor', { name })}
                      className="h-8 rounded-lg border border-input bg-card px-2 text-sm"
                      value={termId}
                      onChange={(e) => setChosen((c) => ({ ...c, [a._id]: e.target.value }))}
                    >
                      {terms.map((term) => (
                        <option key={term._id} value={term._id}>
                          {term.name}
                        </option>
                      ))}
                    </select>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={assign.isPending}
                      aria-label={t('training.placement.assignRunFor', { name })}
                      onClick={() => assign.mutate({ id: a._id, termId })}
                    >
                      {t('training.placement.assignRun')}
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function consentNote(student, t, language) {
  const { granted, source, at } = student.placementConsent ?? {};
  const date = fmtDate(at, language);
  if (granted === undefined) {
    return student.hasLogin ? t('training.placement.consentAskStudent') : null;
  }
  if (source === 'student') {
    return t(`training.placement.${granted ? 'consentByStudent' : 'withdrawnByStudent'}`, { date });
  }
  const name = student.consentRecordedBy ?? t('training.placement.staff');
  return t(`training.placement.${granted ? 'consentByStaff' : 'withdrawnByStaff'}`, { name, date });
}

function ConsentSection({ roster, canWrite, onChanged }) {
  const { t, i18n } = useTranslation();
  const set = useMutation({
    mutationFn: ({ id, granted }) => api.put(`/training/students/${id}/consent`, { granted }),
    onSuccess: onChanged,
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{t('training.placement.consent')}</CardTitle>
        <p className="text-sm text-muted-foreground">{t('training.placement.consentHint')}</p>
      </CardHeader>
      <CardContent>
        {set.error && <ErrorNote error={set.error} />}
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {roster.map(({ student }) => (
            <li key={student._id}>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(student.placementConsent?.granted)}
                  // Staff may always withdraw, but a student with a login agrees themselves.
                  disabled={
                    !canWrite ||
                    set.isPending ||
                    (student.hasLogin && !student.placementConsent?.granted)
                  }
                  onChange={(e) => set.mutate({ id: student._id, granted: e.target.checked })}
                />
                {fullName(student)}
              </label>
              <p className="pl-5 text-xs text-muted-foreground">
                {consentNote(student, t, i18n.language)}
              </p>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

export default function PlacementPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const canWrite = hasPermission(user, 'training:write');
  const batch = useBatch();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');

  const employersQuery = useQuery({
    queryKey: ['training-employers'],
    queryFn: () => api.get('/training/employers').then((r) => r.data),
  });
  const placementsQuery = useQuery({
    queryKey: ['training-placements', batch.sectionId],
    queryFn: () =>
      api
        .get('/training/placements', { params: { sectionId: batch.sectionId } })
        .then((r) => r.data),
    enabled: batch.ready,
  });
  const rosterQuery = useQuery({
    queryKey: ['training-roster', batch.sectionId],
    queryFn: () =>
      api
        .get('/training/enrollments', { params: { sectionId: batch.sectionId } })
        .then((r) => r.data),
    enabled: batch.ready,
  });

  const everyRun = placementsQuery.data ?? [];
  const allApplications = everyRun.filter((a) => a.termId === batch.termId);
  const unassigned = everyRun.filter((a) => !a.termId);
  const applications = allApplications.filter((a) =>
    matchesQuery(search, fullName(a.student), a.student?.admissionNo, a.employer?.name, a.role)
  );

  function exportCsv() {
    downloadCsv(
      'placements.csv',
      [
        t('training.common.student'),
        t('training.readiness.admissionNo'),
        t('training.placement.employer'),
        t('training.placement.role'),
        t('training.placement.stageLabel'),
        t('training.placement.applied'),
      ],
      applications.map((a) => [
        fullName(a.student),
        a.student?.admissionNo,
        a.employer?.name,
        a.role,
        t(`training.stage.${a.stage}`),
        fmtDate(a.appliedAt, i18n.language),
      ])
    );
  }

  const roster = (rosterQuery.data ?? []).filter((r) => r.status !== 'dropped');
  const employers = (employersQuery.data ?? []).filter((e) => e.active !== false);
  const refreshPlacements = () =>
    queryClient.invalidateQueries({ queryKey: ['training-placements'] });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('training.placement.title')}
        description={t('training.placement.description')}
      />
      <BatchGate batch={batch}>
        <BatchPicker batch={batch} />
        <EmployerSection
          employers={employers}
          canWrite={canWrite}
          onChanged={() => queryClient.invalidateQueries({ queryKey: ['training-employers'] })}
        />
        {canWrite && (
          <NewApplicationForm
            roster={roster}
            employers={employers}
            termId={batch.termId}
            onCreated={refreshPlacements}
          />
        )}

        {placementsQuery.isLoading && <ListSkeleton />}
        {placementsQuery.error && (
          <ErrorNote error={placementsQuery.error} onRetry={placementsQuery.refetch} />
        )}
        {placementsQuery.isSuccess && allApplications.length === 0 && (
          <EmptyState
            title={t('training.placement.none')}
            description={t('training.placement.noneHint')}
          />
        )}
        {allApplications.length > 0 && (
          <TableTools
            query={search}
            onQuery={setSearch}
            shown={applications.length}
            total={allApplications.length}
            onExport={exportCsv}
          />
        )}
        {allApplications.length > 0 && applications.length === 0 && (
          <EmptyState title={t('common.noMatches')} />
        )}
        {applications.length > 0 && (
          <Card>
            <CardContent className="pt-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('training.common.student')}</TableHead>
                    <TableHead>{t('training.placement.employer')}</TableHead>
                    <TableHead>{t('training.placement.role')}</TableHead>
                    <TableHead>{t('training.placement.stageLabel')}</TableHead>
                    <TableHead>{t('training.placement.applied')}</TableHead>
                    <TableHead>
                      <span className="sr-only">{t('training.placement.move')}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {applications.map((application) => (
                    <ApplicationRow
                      key={application._id}
                      application={application}
                      canWrite={canWrite}
                      onChanged={refreshPlacements}
                    />
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )}

        {unassigned.length > 0 && (
          <UnassignedApplications
            applications={unassigned}
            terms={batch.terms}
            defaultTermId={batch.termId}
            canWrite={canWrite}
            onChanged={refreshPlacements}
          />
        )}

        <ConsentSection
          roster={roster}
          canWrite={canWrite}
          onChanged={() => queryClient.invalidateQueries({ queryKey: ['training-roster'] })}
        />
      </BatchGate>
    </div>
  );
}
