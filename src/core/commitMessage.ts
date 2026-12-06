/**
 * Commit message templates and suggestions. The suggestion is only a starting
 * point in an editable field; the user always decides the final text (REQ-4.0.3).
 */

/** Values available to a template. */
export interface MessageValues {
  /** Folder name shown to the user. */
  folder: string;
  /** Number of files being committed. */
  count: number;
  date: Date;
}

/** Formats a date as `YYYY-MM-DD HH:mm` in local time. */
export function formatDate(d: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * Replaces `{{folder}}`, `{{count}}` and `{{date}}` in a template.
 * Unknown placeholders are left as they are so a typo is visible, not silently dropped.
 */
export function renderCommitMessage(template: string, values: MessageValues): string {
  return template
    .replace(/\{\{\s*folder\s*\}\}/g, values.folder)
    .replace(/\{\{\s*count\s*\}\}/g, String(values.count))
    .replace(/\{\{\s*date\s*\}\}/g, formatDate(values.date))
    .trim();
}
