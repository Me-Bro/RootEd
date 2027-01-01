import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { hasOneTierBatches } from '@rooted/shared/utils';
import api from '@/lib/api.js';
import { useAuth } from '@/contexts/useAuth.js';
import { fmtDate } from '@/lib/format.js';
import { PageHeader } from '@/components/ui/PageHeader.jsx';
import { Button } from '@/components/ui/Button.jsx';
import { Input } from '@/components/ui/Input.jsx';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/Card.jsx';
import { EmptyState, ErrorNote, Spinner } from '@/components/ui/Feedback.jsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table.jsx';

const EMPTY_RANGE = { name: '', startDate: '', endDate: '' };

/** name + start + end: an academic year and a term are the same three fields. */
function RangeForm({ submitLabel, mutation, onDone }) {
  const { t } = useTranslation();
  const [form, setForm] = useState(EMPTY_RANGE);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const save = useMutation({
    mutationFn: () => mutation(form),
    onSuccess: () => {
      setForm(EMPTY_RANGE);
      onDone();
    },
  });

  return (
    <form
      className="grid gap-3 sm:grid-cols-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Input label={t('setup.name')} value={form.name} onChange={set('name')} required />
      <Input
        label={t('setup.startDate')}
        type="date"
        value={form.startDate}
        onChange={set('startDate')}
        required
      />
      <Input
        label={t('setup.endDate')}
        type="date"
        min={form.startDate}
        value={form.endDate}
        onChange={set('endDate')}
        required
      />
      <div className="flex items-end">
        <Button type="submit" disabled={save.isPending}>
          {submitLabel}
        </Button>
      </div>
      {save.error && (
        <div className="sm:col-span-4">
          <ErrorNote error={save.error} />
        </div>
      )}
    </form>
  );
}

function TermsCard() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const years = useQuery({
    queryKey: ['academic-years'],
    queryFn: () => api.get('/academic/years').then((r) => r.data),
  });
  const terms = useQuery({
    queryKey: ['terms'],
    queryFn: () => api.get('/academic/terms').then((r) => r.data),
  });
  const refresh = (key) => () => queryClient.invalidateQueries({ queryKey: [key] });

  // POST /academic/years makes the new year the active one.
  const year = years.data?.find((y) => y.isActive) ?? years.data?.[0];

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{t('setup.terms.title')}</CardTitle>
        <CardDescription>{t('setup.terms.hint')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {(years.isLoading || terms.isLoading) && <Spinner />}
        {(years.error || terms.error) && (
          <ErrorNote error={years.error || terms.error} onRetry={terms.refetch} />
        )}
        {years.data && !year && (
          <>
            <p className="text-sm">{t('setup.terms.needYear')}</p>
            <RangeForm
              submitLabel={t('setup.terms.createYear')}
              mutation={(form) => api.post('/academic/years', form)}
              onDone={refresh('academic-years')}
            />
          </>
        )}
        {year && (
          <RangeForm
            submitLabel={t('setup.terms.add')}
            mutation={(form) => api.post('/academic/terms', { academicYearId: year._id, ...form })}
            onDone={refresh('terms')}
          />
        )}
        {terms.data?.length === 0 && <EmptyState title={t('setup.terms.none')} />}
        {terms.data?.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('setup.name')}</TableHead>
                <TableHead>{t('setup.startDate')}</TableHead>
                <TableHead>{t('setup.endDate')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {terms.data.map((term) => (
                <TableRow key={term._id}>
                  <TableCell className="font-medium">{term.name}</TableCell>
                  <TableCell>{fmtDate(term.startDate, i18n.language)}</TableCell>
                  <TableCell>{fmtDate(term.endDate, i18n.language)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function SubjectRow({ subject, onChanged }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: subject.name, code: subject.code });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const save = useMutation({
    mutationFn: () => api.patch(`/academic/subjects/${subject._id}`, form),
    onSuccess: () => {
      setEditing(false);
      onChanged();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/academic/subjects/${subject._id}`),
    onSuccess: onChanged,
  });
  const error = save.error || remove.error;

  return (
    <TableRow>
      <TableCell className="font-medium">
        {editing ? (
          <Input aria-label={t('setup.name')} value={form.name} onChange={set('name')} required />
        ) : (
          subject.name
        )}
      </TableCell>
      <TableCell>
        {editing ? (
          <Input aria-label={t('setup.code')} value={form.code} onChange={set('code')} required />
        ) : (
          subject.code
        )}
        {error && <ErrorNote error={error} />}
      </TableCell>
      <TableCell>
        <span className="flex justify-end gap-1.5">
          {editing ? (
            <>
              <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
                {t('common.save')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(false)}>
                {t('common.cancel')}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                {t('setup.subjects.edit')}
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={remove.isPending}
                onClick={() =>
                  window.confirm(t('setup.subjects.confirmDelete', { name: subject.name })) &&
                  remove.mutate()
                }
              >
                {t('setup.subjects.delete')}
              </Button>
            </>
          )}
        </span>
      </TableCell>
    </TableRow>
  );
}

function SubjectsCard() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ name: '', code: '' });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const subjects = useQuery({
    queryKey: ['subjects'],
    queryFn: () => api.get('/academic/subjects').then((r) => r.data),
  });
  const create = useMutation({
    mutationFn: () => api.post('/academic/subjects', form),
    onSuccess: () => {
      setForm({ name: '', code: '' });
      queryClient.invalidateQueries({ queryKey: ['subjects'] });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{t('setup.subjects.title')}</CardTitle>
        <CardDescription>{t('setup.subjects.hint')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form
          className="grid gap-3 sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <div className="sm:col-span-2">
            <Input label={t('setup.name')} value={form.name} onChange={set('name')} required />
          </div>
          <Input label={t('setup.code')} value={form.code} onChange={set('code')} required />
          <div className="flex items-end">
            <Button type="submit" disabled={create.isPending}>
              {t('setup.subjects.add')}
            </Button>
          </div>
        </form>
        {create.error && <ErrorNote error={create.error} />}
        {subjects.isLoading && <Spinner />}
        {subjects.error && <ErrorNote error={subjects.error} onRetry={subjects.refetch} />}
        {subjects.data?.length === 0 && <EmptyState title={t('setup.subjects.none')} />}
        {subjects.data?.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('setup.name')}</TableHead>
                <TableHead>{t('setup.code')}</TableHead>
                <TableHead>
                  <span className="sr-only">{t('setup.subjects.actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {subjects.data.map((s) => (
                <SubjectRow
                  key={s._id}
                  subject={s}
                  onChanged={() => queryClient.invalidateQueries({ queryKey: ['subjects'] })}
                />
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/** One name field and its button: adds a programme or a batch. */
function AddNameForm({ label, submitLabel, add, onDone }) {
  const [name, setName] = useState('');
  const save = useMutation({
    mutationFn: () => add(name.trim()),
    onSuccess: () => {
      setName('');
      onDone();
    },
  });
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) save.mutate();
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-64">
          <Input
            label={label}
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </div>
        <Button type="submit" variant="outline" disabled={save.isPending}>
          {submitLabel}
        </Button>
      </div>
      {save.error && <ErrorNote error={save.error} />}
    </form>
  );
}

/** A name with a Rename button that turns it into a field. */
function RenamableName({ name, rename, onDone, className }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(null);
  const save = useMutation({
    mutationFn: () => rename(draft.trim()),
    onSuccess: () => {
      setDraft(null);
      onDone();
    },
  });

  if (draft === null) {
    return (
      <span className="flex items-center gap-2">
        <span className={className}>{name}</span>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t('setup.batches.renameFor', { name })}
          onClick={() => setDraft(name)}
        >
          {t('setup.batches.rename')}
        </Button>
      </span>
    );
  }
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (draft.trim()) save.mutate();
      }}
    >
      <span className="flex flex-wrap items-center gap-1.5">
        <Input
          aria-label={t('setup.batches.newNameFor', { name })}
          value={draft}
          maxLength={100}
          onChange={(e) => setDraft(e.target.value)}
          required
        />
        <Button size="sm" type="submit" disabled={save.isPending}>
          {t('common.save')}
        </Button>
        <Button size="sm" variant="outline" onClick={() => setDraft(null)}>
          {t('common.cancel')}
        </Button>
      </span>
      {save.error && <ErrorNote error={save.error} />}
    </form>
  );
}

function BatchesCard() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // The key every batch picker reads, so a new batch is on offer straight away.
  const classes = useQuery({
    queryKey: ['classes-with-sections'],
    queryFn: () => api.get('/academic/classes?includeSections=true').then((r) => r.data),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['classes-with-sections'] });

  return (
    <Card data-testid="batches-card">
      <CardHeader>
        <CardTitle as="h2">{t('setup.batches.title')}</CardTitle>
        <CardDescription>{t('setup.batches.hint')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <AddNameForm
          label={t('setup.batches.programmeName')}
          submitLabel={t('setup.batches.addProgramme')}
          add={(name) => api.post('/academic/classes', { name })}
          onDone={refresh}
        />
        {classes.isLoading && <Spinner />}
        {classes.error && <ErrorNote error={classes.error} onRetry={classes.refetch} />}
        {classes.data?.length === 0 && <EmptyState title={t('setup.batches.none')} />}
        {classes.data?.map((programme) => (
          <section
            key={programme._id}
            aria-label={programme.name}
            className="flex flex-col gap-3 rounded-lg border border-border p-3"
          >
            <RenamableName
              name={programme.name}
              className="font-medium"
              rename={(name) => api.patch(`/academic/classes/${programme._id}`, { name })}
              onDone={refresh}
            />
            {programme.sections.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('setup.batches.noBatches')}</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {programme.sections.map((section) => (
                  <li key={section._id}>
                    <RenamableName
                      name={section.name}
                      rename={(name) => api.patch(`/academic/sections/${section._id}`, { name })}
                      onDone={refresh}
                    />
                  </li>
                ))}
              </ul>
            )}
            <AddNameForm
              label={t('setup.batches.batchNameIn', { programme: programme.name })}
              submitLabel={t('setup.batches.addBatch')}
              add={(name) => api.post('/academic/sections', { classId: programme._id, name })}
              onDone={refresh}
            />
          </section>
        ))}
      </CardContent>
    </Card>
  );
}

export default function SetupPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('setup.title')} description={t('setup.description')} />
      <TermsCard />
      <SubjectsCard />
      {/* a one-tier organisation's batch is not a class with sections; its own app makes it */}
      {!hasOneTierBatches(user.orgType) && <BatchesCard />}
    </div>
  );
}
