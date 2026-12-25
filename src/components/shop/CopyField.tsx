import { useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { labelClass } from '../courses/courseFormat';

/** Nur lesbares Feld mit Kopierknopf. */
export function CopyField({ label, value, hint }: { label: string; value: string; hint?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setCopied(true); } catch { input.current?.select(); }
  };
  return <div>
    <label className={labelClass}>{label}
      <span className="mt-1.5 flex gap-2">
        <input ref={input} readOnly value={value} onFocus={event => event.target.select()} spellCheck={false} className="form-input form-input-compact min-w-0 flex-1 font-mono text-xs" />
        <button type="button" onClick={() => void copy()} aria-label={copied ? `${label} kopiert` : `${label} kopieren`} title={copied ? 'Kopiert' : 'Kopieren'} className="btn-secondary inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg">{copied ? <Check className="h-4 w-4 text-green-600" /> : <Copy className="h-4 w-4" />}</button>
      </span>
    </label>
    {hint && <p className="mt-1 text-xs text-gray-500">{hint}</p>}
  </div>;
}
