import sanitizeHtml from 'sanitize-html';

/** Rich-text allow-list for task descriptions/instructions. Everything else (scripts, handlers, styles) is stripped. */
export function cleanHtml(input: string | undefined | null): string {
  if (!input) return '';
  return sanitizeHtml(input, {
    allowedTags: ['p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'ul', 'ol', 'li', 'a', 'h3', 'h4', 'blockquote', 'code', 'pre', 'hr'],
    allowedAttributes: { a: ['href', 'title'] },
    allowedSchemes: ['http', 'https', 'mailto'],
    transformTags: { a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer', target: '_blank' }) },
  });
}

/** Plain text only (titles, remarks, comments). */
export function cleanText(input: string | undefined | null): string {
  return sanitizeHtml(input ?? '', { allowedTags: [], allowedAttributes: {} })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}
