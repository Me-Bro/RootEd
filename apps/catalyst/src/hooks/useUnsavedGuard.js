import { useEffect } from 'react';
import { useBlocker } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

/**
 * Asks before unsaved changes are lost: on a link, the back button, another batch, run or date
 * (all of them live in the URL), and on closing or reloading the tab.
 */
export function useUnsavedGuard(dirty) {
  const { t } = useTranslation();
  const blocker = useBlocker(
    ({ currentLocation: a, nextLocation: b }) =>
      dirty && (a.pathname !== b.pathname || a.search !== b.search)
  );

  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm(t('common.unsaved'))) blocker.proceed();
    else blocker.reset();
  }, [blocker, t]);

  useEffect(() => {
    if (!dirty) return undefined;
    const ask = (e) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirty]);
}
