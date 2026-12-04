import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_CENTRE_PROFILE } from '@rooted/shared/constants';
import { hasCoachingOrg } from '@rooted/shared/utils';
import api from '../../lib/api.js';
import { useAuth } from '../../contexts/useAuth.js';
import { apiError } from '../../utils/studyCenter.js';
import { Button } from '../ui/Button.jsx';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog.jsx';
import CentreProfileChoice from './CentreProfileChoice.jsx';

// The one-time first-run question for a coaching or tuition center: Coaching or Tuition.
// Shown to a tenant:admin while no profile has been saved. The default (coaching) is already
// in force, so closing it without choosing is harmless; it simply asks again next time.
function Prompt() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: ['tenant-settings'],
    queryFn: () => api.get('/tenant/settings').then((r) => r.data),
  });
  const [dismissed, setDismissed] = useState(false);
  const [choice, setChoice] = useState(DEFAULT_CENTRE_PROFILE);
  const [error, setError] = useState('');

  const save = useMutation({
    mutationFn: () => api.patch('/tenant/settings', { centre: { profile: choice } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tenant-settings'] });
    },
    onError: (err) => setError(apiError(err, t('centre.saveFailed'))),
  });

  // The saved value is read raw: the resolved one always shows the default.
  const unset = settings.isSuccess && !settings.data?.settings?.centre?.profile;
  if (!unset || dismissed) return null;

  return (
    <Dialog open onOpenChange={(open) => !open && setDismissed(true)}>
      <DialogContent className="sm:max-w-md" data-testid="centre-profile-prompt">
        <DialogHeader>
          <DialogTitle>{t('centre.promptTitle')}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{t('centre.promptBody')}</p>
        <CentreProfileChoice value={choice} onChange={setChoice} name="prompt-profile" />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? t('common.saving') : t('centre.promptContinue')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Mounts the prompt only for the people and the org type it is for, so nobody else fetches settings. */
export default function CentreProfilePrompt() {
  const { user } = useAuth();
  const isAdmin = (user?.permissions ?? []).includes('tenant:admin');
  const isSuperAdmin = user?.systemRole === 'super_admin';
  if (!isAdmin || isSuperAdmin || !hasCoachingOrg(user?.orgType)) return null;
  return <Prompt />;
}
