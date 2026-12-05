// The parentAlert job: a delivery that failed on every channel fails the job so BullMQ retries
// it; after the last attempt the dedupe claim is released (TICKET-012 follow-up).
import { jest } from '@jest/globals';

const sendAlert = jest.fn();
const releaseAlert = jest.fn(async () => undefined);
jest.unstable_mockModule('../services/alerts/index.js', () => ({ sendAlert, releaseAlert }));
jest.unstable_mockModule('../config/redis.js', () => ({ redis: {} }));
jest.unstable_mockModule('bullmq', () => ({ Worker: class {} }));
jest.unstable_mockModule('../services/email.service.js', () => ({
  sendAccountClaim: jest.fn(),
}));

const { handleParentAlert, releaseExhaustedAlert } = await import('../workers/bulkEmail.worker.js');

const job = {
  tenantId: 't1',
  studentId: 's1',
  kind: 'absence',
  payload: {},
  dedupeKey: 'absence:k',
};

beforeEach(() => {
  sendAlert.mockReset();
  releaseAlert.mockClear();
});

describe('handleParentAlert', () => {
  test('a delivered alert completes the job', async () => {
    sendAlert.mockResolvedValue({ status: 'sent' });
    await expect(handleParentAlert([job])).resolves.toBeUndefined();
    expect(sendAlert).toHaveBeenCalledWith(expect.objectContaining({ claim: false }));
  });

  test('a duplicate, disabled or opted-out alert completes the job (nothing to retry)', async () => {
    for (const status of ['duplicate', 'disabled', 'opted_out', 'no_recipient', 'not_found']) {
      sendAlert.mockResolvedValue({ status });
      await expect(handleParentAlert([job])).resolves.toBeUndefined();
    }
  });

  test('a retryable failure fails the job so the queue retries it', async () => {
    sendAlert.mockResolvedValue({ status: 'failed', retryable: true });
    await expect(handleParentAlert([job])).rejects.toThrow(/not delivered/i);
  });

  test('a render failure (failed, not retryable) completes the job: retrying cannot help', async () => {
    sendAlert.mockResolvedValue({ status: 'failed' });
    await expect(handleParentAlert([job])).resolves.toBeUndefined();
  });
});

describe('releaseExhaustedAlert', () => {
  const failedJob = (attemptsMade, attempts = 3, name = 'parentAlert') => ({
    name,
    attemptsMade,
    opts: { attempts },
    data: { kind: 'parentAlert', args: [job] },
  });

  test('keeps the claim while attempts remain', async () => {
    await releaseExhaustedAlert(failedJob(1));
    expect(releaseAlert).not.toHaveBeenCalled();
  });

  test('releases the claim after the last attempt so a later trigger can queue it again', async () => {
    await releaseExhaustedAlert(failedJob(3));
    expect(releaseAlert).toHaveBeenCalledWith('t1', 'absence:k');
  });

  test('leaves other job kinds alone', async () => {
    await releaseExhaustedAlert(failedJob(3, 3, 'accountClaim'));
    expect(releaseAlert).not.toHaveBeenCalled();
  });
});
