import { z } from 'zod';
import { indianMobileSchema } from './studyCenter.schema.js';
import { dayStringSchema } from './fee.schema.js';

// The enquiry funnel of a coaching or tuition center (TICKET-012 phase 6). The phone is the
// walk-in phone: the same normaliser, so a number typed any way finds the same lead.

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const LEAD_SOURCES = ['walk_in', 'call', 'referral', 'social', 'other'];
export const LEAD_STAGES = ['new', 'contacted', 'demo_scheduled', 'demo_done', 'admitted', 'lost'];

const timeString = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Invalid time');
const name = z.string().trim().min(1, 'Name is required').max(100);
const optionalText = (max) => z.string().trim().max(max).optional();

export const createLeadSchema = z
  .object({
    name,
    phone: indianMobileSchema,
    parentName: optionalText(100),
    source: z.enum(LEAD_SOURCES).default('other'),
    interest: optionalText(300),
    batchId: objectId.optional(),
    nextFollowUpAt: dayStringSchema.optional(),
    assignedTo: objectId.optional(),
  })
  .strict();

// Stage, student and notes have their own endpoints, so a patch cannot carry them.
export const updateLeadSchema = z
  .object({
    name: name.optional(),
    phone: indianMobileSchema.optional(),
    parentName: z.string().trim().max(100).nullable().optional(),
    source: z.enum(LEAD_SOURCES).optional(),
    interest: z.string().trim().max(300).nullable().optional(),
    batchId: objectId.nullable().optional(),
    nextFollowUpAt: dayStringSchema.nullable().optional(),
    assignedTo: objectId.nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const leadStageSchema = z
  .object({
    // Any stage parses; the stage rules (utils/leadStages) refuse the moves that are not allowed.
    stage: z.enum(LEAD_STAGES),
    reason: optionalText(300),
  })
  .strict()
  .refine((v) => v.stage !== 'lost' || Boolean(v.reason), {
    message: 'A reason is required to mark a lead lost',
    path: ['reason'],
  });

export const leadNoteSchema = z
  .object({
    text: z.string().trim().min(1, 'Write a note').max(1000),
    nextFollowUpAt: dayStringSchema.nullable().optional(),
  })
  .strict();

// A demo class is a one-off ClassSession of the lead's batch (kind is fixed to 'demo').
export const leadDemoSchema = z
  .object({
    batchId: objectId.optional(),
    subjectId: objectId,
    teacherId: objectId,
    date: dayStringSchema,
    startTime: timeString,
    endTime: timeString,
    topic: optionalText(200),
    room: z.string().trim().min(1).max(60).optional(),
    mode: z.enum(['offline', 'online', 'hybrid']).optional(),
  })
  .strict()
  .refine((v) => v.endTime > v.startTime, {
    message: 'endTime must be after startTime',
    path: ['endTime'],
  });

// The prefilled admission form. Everything is optional: the lead already holds the name,
// phone, parent and batch.
export const admitLeadSchema = z
  .object({
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    batchId: objectId.optional(),
    feeStructureId: objectId.optional(),
    feeStructureStartDate: dayStringSchema.optional(),
  })
  .strict();

export const leadListQuerySchema = z.object({
  stage: z.enum(LEAD_STAGES).optional(),
  q: z.string().trim().max(100).optional(),
});

export const leadReportQuerySchema = z.object({
  from: dayStringSchema.optional(),
  to: dayStringSchema.optional(),
});
