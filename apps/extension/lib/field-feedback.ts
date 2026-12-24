import type { FieldKind } from './autofill/scan';

/** Review metadata never contains applicant values. Tokens belong to one live fill session. */
export interface FieldFeedback {
  token: string;
  label: string;
  required: boolean;
  status: 'verified' | 'review' | 'missing' | 'entered' | 'optional';
  source: 'profile' | 'memory' | 'preset' | 'ai' | 'page' | 'none';
  reason: string;
  /** A limit found in the field's label or native maxlength, excluding the generic fallback. */
  characterLimit?: number;
  /** An explicit maximum word count found in the field label or associated help text. */
  wordLimit?: number;
  minWordLimit?: number;
  /** The scanned control type lets the sidebar distinguish cover-letter text fields from uploads. */
  kind?: FieldKind;
  /** An empty free response that can be drafted on the chosen chat website. */
  draft?: boolean;
}
export const FIELD_STATUS_LABELS: Record<FieldFeedback['status'], string> = {
  verified: 'Verified', review: 'Review', missing: 'Missing', entered: 'Entered by you', optional: 'Optional',
};
export function feedbackPriority(field: Pick<FieldFeedback, 'status' | 'required'>): number {
  return field.status === 'missing' ? field.required ? 0 : 1 : field.status === 'review' ? 2 : field.status === 'optional' ? 4 : 5;
}
export function parseFieldFeedback(value: unknown): FieldFeedback[] {
  if (!Array.isArray(value) || value.length > 200) throw new Error('Invalid field feedback.');
  const tokens = new Set<string>();
  return value.map(raw => {
    const f = raw as FieldFeedback | undefined;
    if (!f || typeof f.token !== 'string' || !/^[a-z0-9-]{1,100}$/i.test(f.token) || tokens.has(f.token) ||
      typeof f.label !== 'string' || !f.label.trim() || f.label.length > 700 || typeof f.required !== 'boolean' ||
      !['verified', 'review', 'missing', 'entered', 'optional'].includes(f.status) ||
      !['profile', 'memory', 'preset', 'ai', 'page', 'none'].includes(f.source) ||
      (f.characterLimit !== undefined && (!Number.isInteger(f.characterLimit) || f.characterLimit < 1 || f.characterLimit >= 100000)) ||
      (f.wordLimit !== undefined && (!Number.isInteger(f.wordLimit) || f.wordLimit < 1 || f.wordLimit > 5000)) ||
      (f.minWordLimit !== undefined && (!Number.isInteger(f.minWordLimit) || f.minWordLimit < 1 || f.minWordLimit > 5000 || (f.wordLimit !== undefined && f.minWordLimit > f.wordLimit))) ||
      (f.kind !== undefined && !['text', 'textarea', 'select', 'combobox', 'radio', 'checkbox', 'checkboxGroup', 'yesno', 'file', 'listbox', 'prompt'].includes(f.kind)) ||
      typeof f.reason !== 'string' || f.reason.length > 300 || (f.draft !== undefined && f.draft !== true)) throw new Error('Invalid field feedback.');
    tokens.add(f.token);
    return { token: f.token, label: f.label, required: f.required, status: f.status, source: f.source, reason: f.reason, ...(f.characterLimit ? { characterLimit: f.characterLimit } : {}), ...(f.wordLimit ? { wordLimit: f.wordLimit } : {}), ...(f.minWordLimit ? { minWordLimit: f.minWordLimit } : {}), ...(f.kind ? { kind: f.kind } : {}), ...(f.draft ? { draft: true as const } : {}) };
  });
}
