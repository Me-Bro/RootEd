import { Worker } from 'bullmq';
import { redis } from '../config/redis.js';
import * as emailService from '../services/email.service.js';
import { sendAlert, releaseAlert } from '../services/alerts/index.js';
import { logger } from '../utils/logger.js';

export const BULK_EMAIL_QUEUE = 'bulk-email';

// Only these may be enqueued. The job names a function rather than carrying a
// rendered body, so a queued job can never be used to post arbitrary HTML into
// somebody's inbox.
// A parent alert (services/alerts): ids and the learner's own payload; the message is built
// from a template here. The enqueue already claimed the dedupe key. A delivery that failed on
// every channel fails the job so the queue retries it (the claim is kept meanwhile, so no twin
// can be queued); a failure retrying cannot fix (a message that will not render) ends the job.
export async function handleParentAlert([job]) {
  const out = await sendAlert({ ...job, claim: false });
  if (out.retryable) throw new Error('Parent alert not delivered on any channel');
}

// After the last attempt the alert is lost for this trigger, so give the key back: the next
// save, publish or tick can raise it again.
export async function releaseExhaustedAlert(job) {
  if (job?.name !== 'parentAlert') return;
  if ((job.attemptsMade ?? 0) < (job.opts?.attempts ?? 1)) return;
  const [alert] = job.data?.args ?? [];
  if (alert?.tenantId && alert?.dedupeKey) {
    await releaseAlert(alert.tenantId, alert.dedupeKey).catch(() => {});
  }
}

const SENDERS = {
  accountClaim: (args) => emailService.sendAccountClaim(...args),
  parentAlert: handleParentAlert,
  enquiryAlert: (args) => emailService.sendEnquiryAlert(...args),
};

export function startBulkEmailWorker() {
  const worker = new Worker(
    BULK_EMAIL_QUEUE,
    async (job) => {
      const send = SENDERS[job.data.kind];
      if (!send) throw new Error(`Unknown bulk email kind: ${job.data.kind}`);
      await send(job.data.args);
    },
    // Deliberately modest: a roster import can enqueue hundreds at once, and
    // the point of the queue is to keep that off the request and away from the
    // provider's rate limit — not to send them as fast as possible.
    { connection: redis, concurrency: 3 }
  );

  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, kind: job?.data?.kind, err }, 'Bulk email job failed');
    releaseExhaustedAlert(job);
  });

  logger.info('Bulk email worker started');
  return worker;
}
