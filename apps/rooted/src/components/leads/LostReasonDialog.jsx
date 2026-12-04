import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button.jsx';
import { Input } from '../ui/Input.jsx';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog.jsx';

// Marking an enquiry lost needs a reason (the server refuses without one).
export default function LostReasonDialog({ onClose, onConfirm, pending, error }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('leads.lost.title')}</DialogTitle>
        </DialogHeader>
        <form
          id="lost-reason-form"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            onConfirm(reason.trim());
          }}
        >
          <Input
            label={t('leads.lost.reason')}
            placeholder={t('leads.lost.placeholder')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={300}
            required
            data-testid="lost-reason"
          />
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            form="lost-reason-form"
            variant="destructive"
            disabled={pending || !reason.trim()}
          >
            {pending ? t('common.saving') : t('leads.lost.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
