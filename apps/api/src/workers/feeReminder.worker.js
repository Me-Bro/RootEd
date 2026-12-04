import { Worker, Queue } from 'bullmq';
import { redis } from '../config/redis.js';
import { logger } from '../utils/logger.js';
import { runFeeReminders } from '../services/feeReminder.service.js';

const QUEUE_NAME = 'fee-reminder';

/**
 * Fee reminders for coaching and tuition centers (TICKET-012 R16). Centres sit in different
 * timezones, so this is not one cron time: it runs every hour and sends for the centres
 * whose own clock says 09:00. Dedupe keys (`fee-reminder:<assignment>:<kind>:<day>`) make a
 * repeat run send nothing.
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
    },
    { connection: redis, concurrency: 1 }
  );

  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, err }, 'Fee reminder job failed');
  });

  logger.info('Fee reminder worker started');
  return worker;
}
