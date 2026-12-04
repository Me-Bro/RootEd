import { zodResolver } from '@hookform/resolvers/zod';

// Shared form-validation helpers: the browser runs the same Zod schema as the API
// (one source of truth), shows its errors in the user's language, and maps the
// server's own field errors back onto the form when the browser could not know.
//
// Pair with `useForm({ mode: 'onTouched' })`: a field is checked when the user
// leaves it, then re-checked on every keystroke so the message clears as soon as it
// is fixed.

const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

// Zod's English default messages are not for users. Map the issue to a translated one.
function messageFor(error, value, t) {
  if (isBlank(value)) return t('common.validation.required');
  if (error.type === 'invalid_string' && /email/i.test(error.message ?? ''))
    return t('common.validation.invalidEmail');
  if (error.type === 'invalid_date') return t('common.validation.invalidDate');
  return t('common.validation.invalidValue');
}

// Rewrites each leaf error's message in place (a nested error is walked, not translated).
export function translateErrors(errors, values, t) {
  for (const [key, error] of Object.entries(errors ?? {})) {
    if (!error) continue;
    if (typeof error.message === 'string' || typeof error.type === 'string') {
      error.message = messageFor(error, values?.[key], t);
    } else {
      translateErrors(error, values?.[key] ?? {}, t);
    }
  }
  return errors;
}

/** A react-hook-form resolver for a shared Zod schema, with translated messages. */
export function formResolver(schema, t) {
  const base = zodResolver(schema);
  return async (values, context, options) => {
    const result = await base(values, context, options);
    translateErrors(result.errors, values, t);
    return result;
  };
}

/**
 * The server's field errors from a failed request as `{ field: message }`, or `{}` when
 * it was not a field-level validation failure. `aliases` renames server keys to form
 * keys (e.g. `{ roleIds: 'roleId' }`); only keys in `knownFields` are returned, so an
 * error for a field the form does not have is never silently dropped (see `unplaced`).
 */
export function serverFieldErrors(err, { knownFields, aliases = {} } = {}) {
  const details = err?.response?.data?.details;
  if (!details || typeof details !== 'object') return { placed: {}, unplaced: [] };
  const placed = {};
  const unplaced = [];
  for (const [key, raw] of Object.entries(details)) {
    const message = [raw].flat()[0];
    if (!message) continue;
    const field = aliases[key] ?? key;
    if (!knownFields || knownFields.includes(field)) placed[field] = String(message);
    else unplaced.push(String(message));
  }
  return { placed, unplaced };
}

/** The lowest step number that holds any of `fields`, or -1. `stepOfField`: { field: step }. */
export function firstStepWithError(fields, stepOfField) {
  const steps = fields.map((f) => stepOfField[f]).filter((s) => s !== undefined);
  return steps.length ? Math.min(...steps) : -1;
}

/**
 * Puts a failed request's field errors on the form. Returns the step to show (or -1 when
 * no field error was placed) and a message for anything the form has no field for.
 */
export function applyServerErrors(err, setError, { stepOfField, aliases, fallback }) {
  const { placed, unplaced } = serverFieldErrors(err, {
    knownFields: Object.keys(stepOfField),
    aliases,
  });
  const fields = Object.keys(placed);
  for (const field of fields) setError(field, { type: 'server', message: placed[field] });
  const general = fields.length
    ? unplaced[0] || ''
    : unplaced[0] || err?.response?.data?.error || fallback;
  return { step: firstStepWithError(fields, stepOfField), general };
}
