import { Worker, Queue } from 'bullmq';
import { redis } from '../config/redis.js';
import { logger } from '../utils/logger.js';
import { runFeeReminders } from '../services/feeReminder.service.js';
import { runMonthlyProgress } from '../services/alerts/monthlyProgress.service.js';

const QUEUE_NAME = 'fee-reminder';

/**
 * Fee reminders for coaching and tuition centers (TICKET-012 R16). Centres sit in different
 * timezones, so this is not one cron time: it runs every hour and sends for the centres
 * whose own clock says 09:00. Dedupe keys (`fee-reminder:<assignment>:<kind>:<day>`) make a
 * repeat run send nothing.
 *
 * The same hourly tick also runs the monthly progress note of tuition centres (TICKET-012
 * R40; its own 1st-of-month 09:00 and month-keyed dedupe), so it needs no worker of its own.
 */
export function startFeeReminderWorker() {
  const queue = new Queue(QUEUE_NAME, { connection: redis });

  queue.add(
    'remind',
    {},
    { repeat: { pattern: '0 * * * *' }, removeOnComplete: 10, removeOnFail: 50 }
  );

  const worker = new Worker(
    QUEUE_NAME,
    async () => {
      const totals = await runFeeReminders(new Date());
      if (totals.sent > 0) logger.info(totals, 'Fee reminders sent');
      // A failure here must not mark the fee run failed (it already ran), nor the reverse.
      try {
        const progress = await runMonthlyProgress(new Date());
        if (progress.sent > 0) logger.info(progress, 'Monthly progress notes sent');
      } catch (err) {
        logger.error({ err }, 'Monthly progress run failed');
      }
    },
    { connection: redis, concurrency: 1 }
  );

  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, err }, 'Fee reminder job failed');
  });

  logger.info('Fee reminder worker started');
  return worker;
}
