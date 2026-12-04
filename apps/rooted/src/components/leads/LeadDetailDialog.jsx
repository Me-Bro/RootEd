import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { useCentreProfile } from '../../hooks/useCentreProfile.js';
import { formatDate, formatDateTime } from '../../utils/intl.js';
import { demoTerm, leadActions } from '../../utils/leads.js';
import { apiError } from '../../utils/studyCenter.js';
import { Badge } from '../ui/Badge.jsx';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Input.jsx';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog.jsx';
import AdmitDialog from './AdmitDialog.jsx';
import DemoDialog from './DemoDialog.jsx';
import LostReasonDialog from './LostReasonDialog.jsx';

// One enquiry: its details, the call log, and the moves the stage allows.
export default function LeadDetailDialog({ leadId, canWrite, onClose }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { profile } = useCentreProfile();
  const term = demoTerm(profile);
  const termLabel = t(`leads.term.${term}`);
  const [sub, setSub] = useState(null); // 'demo' | 'admit' | 'lost'
  const [note, setNote] = useState('');
  const [noteFollowUp, setNoteFollowUp] = useState('');
  const [error, setError] = useState('');
  const [admitted, setAdmitted] = useState(null);

  const { data: lead, isError } = useQuery({
    queryKey: ['lead', leadId],
    queryFn: () => api.get(`/leads/${leadId}`).then((r) => r.data),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['leads'] });
    queryClient.invalidateQueries({ queryKey: ['lead', leadId] });
  };

  const stage = useMutation({
    mutationFn: (body) => api.post(`/leads/${leadId}/stage`, body).then((r) => r.data),
    onSuccess: () => {
      setSub(null);
      refresh();
    },
    onError: (err) => setError(apiError(err, t('leads.detail.failed'))),
  });

  const addNote = useMutation({
    mutationFn: () =>
      api
        .post(`/leads/${leadId}/notes`, {
          text: note.trim(),
          ...(noteFollowUp ? { nextFollowUpAt: noteFollowUp } : {}),
        })
        .then((r) => r.data),
    onSuccess: () => {
      setNote('');
      setNoteFollowUp('');
      refresh();
    },
    onError: (err) => setError(apiError(err, t('leads.detail.failed'))),
  });

  const run = (action) => {
    setError('');
    if (action === 'contacted') stage.mutate({ stage: 'contacted' });
    else if (action === 'demoDone') stage.mutate({ stage: 'demo_done' });
    else if (action === 'reopen') stage.mutate({ stage: 'contacted' });
    else setSub(action);
  };

  const actions = lead && canWrite ? leadActions(lead.stage) : [];

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-lg" data-testid="lead-detail">
          <DialogHeader>
            <DialogTitle>{lead?.name ?? t('common.loading')}</DialogTitle>
          </DialogHeader>
          {isError && <p className="text-sm text-destructive">{t('common.loadFailed')}</p>}
          {lead && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={lead.stage === 'admitted' ? 'success' : 'outline'}>
                  {t(`leads.stage.${lead.stage}`, { term: termLabel })}
                </Badge>
                <span className="text-sm text-muted-foreground">
                  {t(`leads.source.${lead.source}`)}
                </span>
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                <Detail label={t('leads.fields.phone')} value={lead.phone} />
                <Detail label={t('leads.fields.parentName')} value={lead.parentName} />
                <Detail label={t('leads.fields.batch')} value={lead.batchName} />
                <Detail label={t('leads.fields.interest')} value={lead.interest} />
                <Detail
                  label={t('leads.fields.nextFollowUp')}
                  value={lead.nextFollowUpAt && formatDate(lead.nextFollowUpAt)}
                />
                {lead.lostReason && (
                  <Detail label={t('leads.detail.lostReason')} value={lead.lostReason} />
                )}
              </dl>
              {lead.studentId && (
                <Link
                  to={`/academic/students/${lead.studentId}`}
                  className="text-sm text-primary hover:underline"
                  data-testid="lead-student-link"
                >
                  {t('leads.detail.openStudent')}
                </Link>
              )}
              {admitted && (
                <p
                  className="text-sm text-green-700 dark:text-green-400"
                  data-testid="lead-admitted"
                >
                  {t('leads.admit.success', { no: admitted.student?.admissionNo })}
                  {admitted.feeError ? ` ${t('leads.admit.feeError')}` : ''}
                </p>
              )}

              {actions.length > 0 && (
                <div className="flex flex-wrap gap-2" data-testid="lead-actions">
                  {actions.map((a) => (
                    <Button
                      key={a}
                      size="sm"
                      variant={a === 'admit' ? 'default' : a === 'lost' ? 'outline' : 'secondary'}
                      disabled={stage.isPending}
                      onClick={() => run(a)}
                      data-testid={`lead-action-${a}`}
                    >
                      {t(`leads.actions.${a}`, { term: termLabel })}
                    </Button>
                  ))}
                </div>
              )}
              {error && <p className="text-sm text-destructive">{error}</p>}

              <section className="flex flex-col gap-2">
                <h3 className="text-sm font-medium">{t('leads.detail.notes')}</h3>
                {(lead.notes ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('leads.detail.noNotes')}</p>
                ) : (
                  <ul
                    className="flex max-h-48 flex-col gap-1.5 overflow-y-auto"
                    data-testid="lead-notes"
                  >
                    {[...lead.notes].reverse().map((n, i) => (
                      <li
                        key={`${n.at}-${i}`}
                        className={
                          n.kind === 'system'
                            ? 'text-xs text-muted-foreground'
                            : 'rounded-md bg-muted/50 p-2 text-sm'
                        }
                      >
                        {n.text}
                        <span className="ml-2 text-xs text-muted-foreground">
                          {formatDateTime(n.at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {canWrite && lead.stage !== 'admitted' && (
                  <form
                    className="flex flex-col gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setError('');
                      addNote.mutate();
                    }}
                  >
                    <Input
                      label={t('leads.detail.addNote')}
                      placeholder={t('leads.detail.notePlaceholder')}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      maxLength={1000}
                      data-testid="lead-note-text"
                    />
                    <div className="flex items-end gap-2">
                      <Input
                        label={t('leads.fields.nextFollowUp')}
                        type="date"
                        value={noteFollowUp}
                        onChange={(e) => setNoteFollowUp(e.target.value)}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={addNote.isPending || !note.trim()}
                        data-testid="lead-note-save"
                      >
                        {t('leads.detail.saveNote')}
                      </Button>
                    </div>
                  </form>
                )}
              </section>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {sub === 'demo' && lead && (
        <DemoDialog lead={lead} term={term} onClose={() => setSub(null)} onDone={refresh} />
      )}
      {sub === 'admit' && lead && (
        <AdmitDialog
          lead={lead}
          onClose={() => setSub(null)}
          onDone={(data) => {
            setAdmitted(data);
            refresh();
            queryClient.invalidateQueries({ queryKey: ['academic', 'students'] });
          }}
        />
      )}
      {sub === 'lost' && (
        <LostReasonDialog
          pending={stage.isPending}
          error={error}
          onClose={() => setSub(null)}
          onConfirm={(reason) => stage.mutate({ stage: 'lost', reason })}
        />
      )}
    </>
  );
}

function Detail({ label, value }) {
  if (!value) return null;
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
