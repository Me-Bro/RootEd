import { z } from 'zod';
import { BATCH_MODES, CENTRE_PROFILES } from '../constants/index.js';

// The centre settings a coaching_tuition_center can save (the study-center ones live in
// studyCenter.schema.js and are refused here). The profile turns features on; the
// registration number is printed on receipts and shown on the dashboard.
export const coachingCentreSettingsSchema = z
  .object({
    profile: z.enum(CENTRE_PROFILES).optional(),
    registrationNo: z.string().trim().max(60).optional(),
    // Per-tenant switches for the automatic parent alerts. absence, result and fee are on unless
    // set false; progress (the monthly note, tuition profile only) is off unless set true.
    alerts: z
      .object({
        absence: z.boolean().optional(),
        result: z.boolean().optional(),
        fee: z.boolean().optional(),
        progress: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), 'Invalid date');

// The extra fields a coaching or tuition batch (a Class) carries. Every one may be null,
// which clears it. Status (upcoming, running, completed) is derived from the dates.
export const coachingBatchFieldsSchema = z
  .object({
    startDate: day.nullable().optional(),
    endDate: day.nullable().optional(),
    capacity: z.number().int().min(1).max(100000).nullable().optional(),
    mode: z.enum(BATCH_MODES).nullable().optional(),
    target: z.string().trim().max(120).nullable().optional(),
  })
  .refine((v) => !v.startDate || !v.endDate || v.endDate >= v.startDate, {
    message: 'End date must be on or after the start date',
    path: ['endDate'],
  });
