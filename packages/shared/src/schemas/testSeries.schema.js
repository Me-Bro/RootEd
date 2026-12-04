import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');
const dayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const TEST_STATUSES = ['draft', 'published'];
export const MAX_TEST_SECTIONS = 12;
export const MAX_RESULT_ENTRIES = 500;

// `key` is how a result refers to a section. The server assigns s1, s2... when it is left
// out; a client that edits a draft sends the existing keys back.
export const testSectionSchema = z.object({
  key: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,20}$/, 'Use letters, digits, - or _')
    .optional(),
  name: z.string().trim().min(1).max(60),
  subjectId: objectId.optional(),
  maxMarks: z.number().positive().max(1000),
});

// perCorrect/perWrong only feed the entry grid's "12/3" helper; stored marks are final.
export const negativeMarkingSchema = z.object({
  enabled: z.boolean(),
  perWrong: z.number().min(0).max(10).default(0),
  perCorrect: z.number().positive().max(100).default(1),
});

const sectionsField = z
  .array(testSectionSchema)
  .min(1)
  .max(MAX_TEST_SECTIONS)
  .refine(
    (list) => {
      const keys = list.map((s) => s.key).filter(Boolean);
      return new Set(keys).size === keys.length;
    },
    { message: 'Section keys must be unique' }
  );

export const createTestSchema = z.object({
  sectionId: objectId,
  title: z.string().trim().min(1).max(120),
  date: dayString,
  sections: sectionsField,
  negativeMarking: negativeMarkingSchema.optional(),
});

export const updateTestSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    date: dayString,
    sections: sectionsField,
    negativeMarking: negativeMarkingSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const testListQuerySchema = z.object({ sectionId: objectId.optional() });

export const testResultEntrySchema = z.object({
  studentId: objectId,
  absent: z.boolean().optional(),
  marks: z
    .array(z.object({ sectionKey: z.string().min(1).max(20), marks: z.number().finite() }))
    .max(MAX_TEST_SECTIONS)
    .optional(),
  remark: z.string().trim().max(300).optional(),
});

export const saveTestResultsSchema = z.object({
  entries: z.array(testResultEntrySchema).min(1).max(MAX_RESULT_ENTRIES),
});
