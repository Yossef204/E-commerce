/**
 * Escapes special regular expression characters in a string.
 * Prevents regex injection and syntax errors when searching user input with RegExp.
 */
export function escapeRegExp(input: string): string {
  if (!input || typeof input !== 'string') {
    return '';
  }
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
