import { JSDOM } from 'jsdom';
import DOMPurify from 'dompurify';

const { window } = new JSDOM('');
const purify = DOMPurify(window);

/**
 * Recursively sanitize all string values in an object using DOMPurify.
 * @param {unknown} obj
 * @returns {unknown}
 */
export function sanitizeObject(obj) {
  if (typeof obj === 'string') {
    return purify.sanitize(obj);
  }
  if (Array.isArray(obj)) {
    return obj.map(sanitizeObject);
  }
  if (obj !== null && typeof obj === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = sanitizeObject(value);
    }
    return result;
  }
  return obj;
}

// A student's hand-in may be code, which DOMPurify cuts short at the first `<` it takes for a
// tag. This one field is kept as typed; it is checked by handInSchema and only ever shown as
// plain text. Never render it as HTML.
const RAW_TEXT = /^\/me\/assignments\/[^/]+\/submission$/;

/**
 * Express middleware that sanitizes req.body after JSON parsing.
 */
export function sanitizeBody(req, _res, next) {
  if (req.body && typeof req.body === 'object') {
    const { text } = req.body;
    req.body = sanitizeObject(req.body);
    if (typeof text === 'string' && RAW_TEXT.test(req.path)) req.body.text = text;
  }
  next();
}
