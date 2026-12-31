import { hasFeeLedger } from '@rooted/shared/utils';
import { AppError } from './errorHandler.js';

// The Pending fees report reads one-off fees and cycle plans from one list. It exists for
// study centers and coaching/tuition centers; schools and colleges keep Defaulters only.
// Gating on orgType (not a module) keeps them out even though they share the fee module.
export function requireFeeLedgerOrg(req, _res, next) {
  if (!req.tenant) return next(new AppError('Tenant context missing', 400));
  if (!hasFeeLedger(req.tenant.orgType)) {
    return next(new AppError('Not available for this organization type', 403));
  }
  next();
}
