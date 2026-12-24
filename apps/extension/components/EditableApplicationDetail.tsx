import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { sendToBackground } from '@/lib/messages';

type Field = 'role' | 'company' | 'location';
const labels: Record<Field, string> = { role: 'Position', company: 'Company', location: 'Location' };

export function EditableApplicationDetail({ applicationId, field, value, href }: {
  applicationId?: number; field: Field; value?: string; href?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const saving = useRef(false), cancelled = useRef(false);
  const input = useRef<HTMLInputElement>(null), caret = useRef(0);
  const label = labels[field];
  const display = value || (field === 'role' ? 'Untitled role' : field === 'company' ? 'Company unknown' : 'Location unknown');
  const style = field === 'role' ? 'font-semibold text-slate-900' : field === 'company' ? 'font-normal text-slate-900' : 'font-normal text-slate-500';
  useLayoutEffect(() => {
    if (!editing || !input.current) return;
    const el = input.current;
    el.focus();
    const offset = Math.min(caret.current, el.value.length);
    el.setSelectionRange(offset, offset);
  }, [editing]);
  function begin(event: MouseEvent<HTMLButtonElement>) {
    // Capture the browser's text position before replacing the button with the input.
    caret.current = (value ?? '').length;
    if (event.detail > 0 && value) {
      const button = event.currentTarget;
      const range = button.ownerDocument.caretRangeFromPoint(event.clientX, event.clientY);
      if (range && button.contains(range.startContainer)) {
        const prefix = button.ownerDocument.createRange();
        prefix.selectNodeContents(button);
        prefix.setEnd(range.startContainer, range.startOffset);
        caret.current = prefix.toString().length;
      }
    }
    cancelled.current = false;
    setDraft(value ?? ''); setError(''); setEditing(true);
  }
  async function save() {
    if (applicationId === undefined || cancelled.current || saving.current) return;
    if (draft.trim() === (value ?? '').trim()) { setEditing(false); setError(''); return; }
    saving.current = true; setError('');
    try {
      const result = await sendToBackground('updateApplicationDetail', { applicationId, field, value: draft });
      if (!result.ok) { setError(result.error); return; }
      setEditing(false);
    } catch { setError('Could not save this detail. Click the text and try again.'); }
    finally { saving.current = false; }
  }
  return <div className="flex min-w-0 items-center gap-1">
    {editing ? <div className="min-w-0">
      <input ref={input} aria-label={label} value={draft} maxLength={160} placeholder={display}
        className={'block min-w-[1ch] max-w-full [field-sizing:content] border-0 bg-transparent p-0 text-left outline-none focus:outline-none ' + style}
        onChange={event => setDraft(event.target.value)}
        onBlur={() => { void save(); }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.blur(); }
          if (event.key === 'Escape') { event.preventDefault(); cancelled.current = true; setError(''); setEditing(false); }
        }} />
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div> : applicationId !== undefined
      ? <button type="button" onClick={begin} aria-label={'Edit ' + label.toLowerCase()} title={'Click to edit ' + label.toLowerCase()}
          className={'min-w-0 truncate rounded-sm text-left cursor-text decoration-dotted underline-offset-4 hover:underline focus-visible:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 ' + style}>{display}</button>
      : <span className={'min-w-0 truncate ' + style}>{display}</span>}
    {href && <a href={href} target="_blank" rel="noreferrer" aria-label="Open job posting" title="Open job posting"
      className="shrink-0 rounded p-0.5 text-slate-400 hover:text-indigo-700 focus-visible:outline focus-visible:outline-indigo-500">
      <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 3h4v4M13 3 7 9M7 4H3v9h9V9" />
      </svg>
    </a>}
  </div>;
}
