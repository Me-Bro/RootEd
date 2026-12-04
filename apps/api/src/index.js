import './config/env.js';
import * as Sentry from '@sentry/node';
import { connectDB } from './config/db.js';
import { connectMonitoringDB } from './config/monitoringDb.js';
import { connectRedis } from './config/redis.js';
import { ensureBucket } from './services/storage.service.js';
import { logger } from './utils/logger.js';
import { warnOnIndexDrift } from './utils/indexDrift.js';
import { loadMigrations, runMigrations } from './utils/migrations.js';
import { env } from './config/env.js';
import app from './app.js';
import { startAuditWorker } from './workers/audit.worker.js';
import { startReportCardWorker } from './workers/reportCard.worker.js';
import { startExpenseEscalationWorker } from './workers/expenseEscalation.worker.js';
import { startInventoryOverdueWorker } from './workers/inventoryOverdue.worker.js';
import { startTrialExpiryWorker } from './workers/trialExpiry.worker.js';
import { startStockValuationWorker } from './workers/stockValuation.worker.js';
import { startFeeLateChargeWorker } from './workers/feeLateCharge.worker.js';
import { startSalarySlipWorker } from './workers/salarySlip.worker.js';
import { startRequestLogWorker } from './workers/requestLog.worker.js';
import { startBulkEmailWorker } from './workers/bulkEmail.worker.js';
import { startVisitAutoCloseWorker } from './workers/visitAutoClose.worker.js';
import { startFeeReminderWorker } from './workers/feeReminder.worker.js';

async function main() {
  if (env.SENTRY_DSN) {
    Sentry.init({ dsn: env.SENTRY_DSN, environment: env.NODE_ENV });
  }
  await connectDB();
  await connectMonitoringDB();
  await connectRedis();
  await ensureBucket().catch((err) =>
    console.warn('S3 unavailable, uploads will fail:', err.message)
  );
  await runMigrations(await loadMigrations());
  startAuditWorker();
  startReportCardWorker();
  startExpenseEscalationWorker();
  startInventoryOverdueWorker();
  // Nothing to expire while the product is free; starting it would mail every
  // existing tenant about a trial that no longer means anything.
  if (env.BILLING_ENABLED) startTrialExpiryWorker();
  startStockValuationWorker();
  startFeeLateChargeWorker();
  startSalarySlipWorker();
  startRequestLogWorker();
  startBulkEmailWorker();
  startVisitAutoCloseWorker();
  startFeeReminderWorker();

  app.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, 'API server started');
  });

  // Not awaited: it waits on autoIndex finishing, and a schema/database index
  // mismatch is something to shout about, not something to hold the port for.
  void warnOnIndexDrift();
}

main().catch((err) => {
  logger.error({ err }, 'Startup failed');
  process.exit(1);
});
