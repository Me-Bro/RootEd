/**
 * `leads:read` and `leads:write` (the enquiry funnel of coaching and tuition centers, TICKET-012
 * phase 6). DEFAULT_ROLE_TEMPLATES is only read when a tenant is provisioned, so roles that
 * already exist never see the change. The tenant_admin template gets both and the principal
 * template gets the read, like DEFAULT_ROLE_TEMPLATES derives them. Template roles only (a role
 * an admin built by hand is theirs to extend); idempotent ($addToSet). Cached permissions
 * expire within 60s. Every org type gets them, as every org type's admin holds all of
 * PERMISSIONS: the routes are gated by org type, not by the permission.
 */

import { Role, DEFAULT_ROLE_TEMPLATES } from '../models/Role.js';

const TEMPLATES_TO_UPDATE = ['tenant_admin', 'principal'];

export async function up() {
  for (const templateKey of TEMPLATES_TO_UPDATE) {
    const additions = DEFAULT_ROLE_TEMPLATES[templateKey].filter((p) => p.startsWith('leads:'));
    await Role.updateMany(
      { templateKey },
      { $addToSet: { permissions: { $each: additions } } },
      { _bypassTenantScope: true }
    );
  }
}
