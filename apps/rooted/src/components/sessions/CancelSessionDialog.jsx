import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import api from '../../lib/api.js';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Input.jsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog.jsx';

export default function CancelSessionDialog({ session, onClose, onDone }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  const cancel = useMutation({
    mutationFn: () =>
      api.patch(`/academic/sessions/${session._id}/cancel`, { reason }).then((r) => r.data),
    onSuccess: () => {
      onDone();
      onClose();
    },
    onError: (err) => setError(err.response?.data?.error || t('academic.sessions.cancelFailed')),
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t('academic.sessions.cancelTitle', {
              subject: session.subjectName,
              batch: session.batchName,
            })}
          </DialogTitle>
        </DialogHeader>
        <form
          id="cancel-session-form"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            cancel.mutate();
          }}
        >
          <Input
            label={t('academic.sessions.cancelReason')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={300}
            required
          />
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('academic.sessions.keep')}
          </Button>
          <Button
            type="submit"
            form="cancel-session-form"
            variant="destructive"
            disabled={cancel.isPending || !reason.trim()}
          >
            {t('academic.sessions.cancelConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
