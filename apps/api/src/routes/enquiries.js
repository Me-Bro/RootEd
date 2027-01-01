import { Router } from 'express';
import mongoose from 'mongoose';
import { rateLimit } from 'express-rate-limit';
import { enquirySubmitSchema } from '@rooted/shared/schemas';
import { unescapeText } from '@rooted/shared/utils';
import { CollegeEnquiry } from '../models/CollegeEnquiry.js';
import { validate } from '../middleware/validate.js';
import { env, getResetBaseUrl } from '../config/env.js';
import { queueEmail } from '../services/email.service.js';
import { logger } from '../utils/logger.js';

const router = Router();

const enquiryLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: env.NODE_ENV === 'production' ? 5 : 500,
  message: { error: 'Too many submissions, try again later' },
});

const PROGRAMME_NAMES = {
  skill_builder: 'Skill Builder',
  career_ready: 'Career Ready',
  campus_partner: 'Campus Career Partner',
  not_sure: 'Not sure yet',
};

// Never awaited: with Redis down, adding to the queue waits until it is back, and the visitor
// must not. The enquiry is already saved and counted in the super-admin navigation.
function alertTeam({ collegeName, programme }) {
  const url = `${getResetBaseUrl('portal')}/enquiries`;
  for (const email of env.ENQUIRY_ALERT_EMAILS) {
    queueEmail('enquiryAlert', [
      email,
      { collegeName, programme: PROGRAMME_NAMES[programme], url },
    ]).catch((err) => logger.error({ err }, 'enquiry alert could not be queued'));
  }
}

// Public: a college that has no account yet. Bots that fill the hidden
// `website` field get a reply shaped like a real one, so they learn nothing.
router.post('/', enquiryLimiter, validate(enquirySubmitSchema), async (req, res, next) => {
  try {
    const { website, ...fields } = req.body;
    if (website) return res.status(201).json({ id: new mongoose.Types.ObjectId() });
    const text = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, unescapeText(v)]));
    const enquiry = await CollegeEnquiry.create(text);
    alertTeam(enquiry);
    res.status(201).json({ id: enquiry._id });
  } catch (err) {
    next(err);
  }
});

export default router;
