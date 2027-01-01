// The email that tells the platform team about a new enquiry. It must never hold up, fail or
// change the visitor's reply (TICKET-014, R53-R57).
import { jest } from '@jest/globals';

process.env.ENQUIRY_ALERT_EMAILS = ' one@team.test, two@team.test ,';
process.env.CATALYST_PUBLIC_URL = 'https://catalyst.example.com/';

const add = jest.fn();
jest.unstable_mockModule('bullmq', () => ({
  Queue: class {
    add(...args) {
      return add(...args);
    }
  },
  Worker: class {},
}));
jest.unstable_mockModule('../config/redis.js', () => ({ redis: {} }));

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { default: express } = await import('express');
const { default: request } = await import('supertest');
const { CollegeEnquiry } = await import('../models/CollegeEnquiry.js');
const { errorHandler } = await import('../middleware/errorHandler.js');
const { default: enquiriesRouter } = await import('../routes/enquiries.js');

let mongod;
let app;
beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  app = express();
  app.use(express.json());
  app.use('/enquiries', enquiriesRouter);
  app.use(errorHandler);
}, 60_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});
beforeEach(async () => {
  add.mockReset().mockResolvedValue(undefined);
  await CollegeEnquiry.deleteMany({});
});

const send = (patch = {}) =>
  request(app)
    .post('/enquiries')
    .send({
      contactName: 'Meena Joshi',
      collegeName: 'Khatima Degree College',
      email: 'tpo@college.test',
      phone: '+919876543210',
      programme: 'career_ready',
      message: 'Call me after six.',
      ...patch,
    });
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

test('queues one email per address, without the sender’s details', async () => {
  expect((await send()).status).toBe(201);
  await settle();
  const sentTo = add.mock.calls.map(([, job]) => job.args[0]);
  expect(sentTo.sort()).toEqual(['one@team.test', 'two@team.test']);
  const [name, job, options] = add.mock.calls[0];
  expect(name).toBe('enquiryAlert');
  expect(options.attempts).toBe(3);
  expect(job.args[1]).toEqual({
    collegeName: 'Khatima Degree College',
    programme: 'Career Ready',
    url: 'https://catalyst.example.com/enquiries',
  });
});

test('a queue that hangs or fails does not change the reply (AC12)', async () => {
  add.mockReturnValue(new Promise(() => {}));
  expect((await send()).status).toBe(201);
  add.mockRejectedValue(new Error('queue down'));
  expect((await send()).status).toBe(201);
  await settle();
  expect(await CollegeEnquiry.countDocuments()).toBe(2);
});

test('a bot that fills the hidden field sends nothing', async () => {
  expect((await send({ website: 'spam' })).status).toBe(201);
  await settle();
  expect(add).not.toHaveBeenCalled();
  expect(await CollegeEnquiry.countDocuments()).toBe(0);
});
