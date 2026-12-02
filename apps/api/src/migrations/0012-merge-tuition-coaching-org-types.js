/**
 * Tuition and coaching centers were one product under two names (identical
 * modules and terms, no type-specific code), so they are now one orgType,
 * `coaching_tuition_center`. Every tenant stored as `tuition_center` or
 * `coaching_center` is moved over.
 *
 * `enabledModules` overrides are left alone. The old key is not recorded: the
 * two were indistinguishable in behavior. Idempotent: a second run finds no
 * tenant with an old key.
 */

import { Tenant } from '../models/Tenant.js';
import { LEGACY_ORG_TYPE_ALIASES } from '@rooted/shared/constants';

export async function up() {
  const legacy = Object.keys(LEGACY_ORG_TYPE_ALIASES);
  await Tenant.updateMany(
    { orgType: { $in: legacy } },
    { $set: { orgType: LEGACY_ORG_TYPE_ALIASES.tuition_center } }
  );
}
