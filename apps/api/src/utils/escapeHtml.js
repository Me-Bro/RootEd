const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * Escapes a value for interpolation into an email body. sanitizeBody() cleans
 * request *input*; this is output encoding, which is what actually stops an
 * org name or a person's name from injecting markup into somebody else's
 * inbox. Every template routes user-supplied values through it.
 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}
