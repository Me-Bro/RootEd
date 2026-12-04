import { useQuery } from '@tanstack/react-query';
import { DEFAULT_CENTRE_PROFILE, PROFILE_FEATURES } from '@rooted/shared/constants';
import { hasCoachingOrg } from '@rooted/shared/utils';
import api from '../lib/api.js';
import { useAuth } from '../contexts/useAuth.js';

// The profile of a coaching or tuition center (coaching | tuition) and what it turns on.
// Reads the same ['tenant-settings'] query as the centre settings page, so a saved change
// shows everywhere at once. `profile` is null outside coaching_tuition_center, and `has(key)`
// is then always false (the server's hasFeature answers the same way).
export function useCentreProfile() {
  const { user } = useAuth();
  const enabled = hasCoachingOrg(user?.orgType);
  const { data } = useQuery({
    queryKey: ['tenant-settings'],
    enabled,
    queryFn: () => api.get('/tenant/settings').then((r) => r.data),
  });
  const profile = enabled ? (data?.centre?.profile ?? DEFAULT_CENTRE_PROFILE) : null;
  return {
    profile,
    has: (key) => profile !== null && (PROFILE_FEATURES[profile] ?? []).includes(key),
  };
}
