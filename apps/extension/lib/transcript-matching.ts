import type { FilePayload } from './messages';
import type { TranscriptLevel } from './types';

/** Resolve only a uniquely identified transcript. Never substitute another level. */
export function transcriptFor(label: string, name: string, transcripts: { level: TranscriptLevel; file: FilePayload }[], legacy: FilePayload | null): FilePayload | null {
  function levels(text: string): TranscriptLevel[] {
    const normalized = text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
    const under = /\b(undergrad(?:uate)?|bachelor(?:s|'s)?)\b/i.test(normalized);
    const grad = /\b(grad(?:uate)?|postgrad(?:uate)?|master(?:s|'s)?|doctoral|doctorate|ph\.?d\.?)\b/i.test(normalized);
    return [...(under ? ['undergraduate' as const] : []), ...(grad ? ['graduate' as const] : [])];
  }
  const fromLabel = levels(label);
  const requested = fromLabel.length ? fromLabel : levels(name);
  if (requested.length > 1) return null;
  if (requested.length === 1) {
    const matching = transcripts.filter(t => t.level === requested[0]);
    return matching.length === 1 ? matching[0]!.file : null;
  }
  // An unqualified upload is usable only when there is one possible file.
  const files = [...transcripts.map(t => t.file), ...(legacy ? [legacy] : [])];
  return files.length === 1 ? files[0]! : null;
}
