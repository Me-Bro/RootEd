import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');
const dayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const timeString = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Invalid time');

export const SESSION_KINDS = ['regular', 'demo', 'makeup'];
export const SESSION_STATUSES = ['scheduled', 'held', 'cancelled'];
// Longest span one generate / list call covers (about a quarter).
export const MAX_SESSION_RANGE_DAYS = 92;

const rangeRefine = (v) => {
  const days = (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000;
  return days >= 0 && days < MAX_SESSION_RANGE_DAYS;
};
const rangeMessage = {
  message: `Pick a range of at most ${MAX_SESSION_RANGE_DAYS} days, ending after it starts`,
  path: ['to'],
};

export const generateSessionsSchema = z
  .object({ from: dayString, to: dayString, sectionId: objectId.optional() })
  .refine(rangeRefine, rangeMessage);

export const sessionListQuerySchema = z
  .object({
    from: dayString,
    to: dayString,
    sectionId: objectId.optional(),
    teacherId: objectId.optional(),
    status: z.enum(SESSION_STATUSES).optional(),
  })
  .refine(rangeRefine, rangeMessage);

export const createSessionSchema = z
  .object({
    sectionId: objectId,
    subjectId: objectId,
    teacherId: objectId,
    date: dayString,
    startTime: timeString,
    endTime: timeString,
    kind: z.enum(SESSION_KINDS).default('makeup'),
    topic: z.string().trim().max(200).optional(),
    room: z.string().trim().min(1).max(60).optional(),
    mode: z.enum(['offline', 'online', 'hybrid']).optional(),
  })
  .refine((v) => v.endTime > v.startTime, {
    message: 'endTime must be after startTime',
    path: ['endTime'],
  });

export const cancelSessionSchema = z.object({ reason: z.string().trim().min(1).max(300) });

// Everyone on the roster is saved as present; only the exceptions travel.
export const markSessionSchema = z.object({
  exceptions: z
    .array(
      z.object({
        entityId: objectId,
        status: z.enum(['absent', 'late', 'excused', 'present']),
        note: z.string().trim().max(300).optional(),
      })
    )
    .max(500)
    .default([]),
  topic: z.string().trim().max(200).optional(),
});

export const missedQuerySchema = z.object({ studentId: objectId });
