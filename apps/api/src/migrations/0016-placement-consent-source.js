/**
 * Students can now give placement consent themselves, so each decision says who recorded it.
 * Everything recorded before this was typed in by staff. Idempotent.
 */

import { Student } from '../models/Student.js';

export async function up() {
  await Student.updateMany(
    { 'placementConsent.granted': { $exists: true }, 'placementConsent.source': null },
    { $set: { 'placementConsent.source': 'staff' } },
    { _bypassTenantScope: true }
  );
}
