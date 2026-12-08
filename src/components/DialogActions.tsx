import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Save, X, type LucideIcon } from 'lucide-react';

interface DialogActionsProps {
  /** Schließt den Dialog; fehlt er, gibt es keinen Abbrechen-Knopf (z. B. reine Anzeige). */
  onCancel?: () => void;
  cancelLabel?: string;
  cancelDisabled?: boolean;
  /** Beschriftung der Hauptaktion; auf schmalen Fenstern bleibt nur das Symbol. */
  primaryLabel?: string;
  primaryIcon?: LucideIcon;
  /** `submit` löst das Formular des Dialogs aus, `button` ruft `onPrimary` auf. */
  primaryType?: 'submit' | 'button';
  onPrimary?: () => void;
  /** Id eines Formulars, wenn der Knopf außerhalb davon steht. */
  form?: string;
  primaryDisabled?: boolean;
  /** Blendet die Hauptaktion aus (z. B. nur Leserechte). */
  hidePrimary?: boolean;
  primaryTitle?: string;
  /** Gefahrenaktion (z. B. Löschen) statt der normalen Hauptfarbe. */
  danger?: boolean;
  /** Prüfstatus links: Symbol, ab „sm“ mit Text; auf schmalen Fenstern als Hinweis beim Tippen. */
  status?: { icon: ReactNode; label: string; detail?: string };
  /** Weitere Aktionen links der Hauptaktion (bitte selbst mit Symbol und `hidden sm:inline` beschriften). */
  children?: ReactNode;
}

const buttonBase = 'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 sm:px-5';

/**
 * Einheitliche Fußzeile für Dialoge. Alles bleibt in einer Zeile: Reicht der Platz
 * nicht, werden Beschriftungen zu Symbolen (Abbrechen wird ×, die Hauptaktion bekommt
 * ihr Symbol) und der Prüfstatus schrumpft auf sein Symbol.
 */
export function DialogActions({
  onCancel, cancelLabel = 'Abbrechen', cancelDisabled,
  primaryLabel = 'Speichern', primaryIcon: PrimaryIcon = Save, primaryType = 'submit', onPrimary, form,
  primaryDisabled, hidePrimary, primaryTitle, danger, status, children,
}: DialogActionsProps) {
  const [hintOpen, setHintOpen] = useState(false);
  const primaryProps: ButtonHTMLAttributes<HTMLButtonElement> = primaryType === 'submit'
    ? { type: 'submit', form }
    : { type: 'button', onClick: onPrimary };

  return (
    <div className="flex w-full flex-nowrap items-center gap-2">
      <div className="relative mr-auto min-w-0">
        {status && (
          <>
            <button
              type="button"
              onClick={() => setHintOpen(open => !open)}
              onBlur={() => setHintOpen(false)}
              aria-expanded={hintOpen}
              aria-label={status.label}
              title={status.detail || status.label}
              className="flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm text-gray-600"
            >
              {status.icon}
              <span className="hidden whitespace-nowrap sm:inline">{status.label}</span>
            </button>
            {hintOpen && (
              <p role="status" className="absolute bottom-full left-0 z-10 mb-2 w-64 rounded-lg border border-gray-200 bg-white p-3 text-xs text-gray-700 shadow-lg sm:hidden">
                {status.detail || status.label}
              </p>
            )}
          </>
        )}
      </div>
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          disabled={cancelDisabled}
          className={`${buttonBase} border border-gray-300 bg-white font-medium text-gray-700`}
          aria-label={cancelLabel}
          title={cancelLabel}
        >
          <X className="h-4 w-4 sm:hidden" aria-hidden="true" />
          <span className="hidden sm:inline">{cancelLabel}</span>
        </button>
      )}
      {children}
      {!hidePrimary && <button
        {...primaryProps}
        disabled={primaryDisabled}
        aria-label={primaryLabel}
        title={primaryTitle || primaryLabel}
        className={`${buttonBase} ${danger ? 'bg-rose-600 text-white hover:bg-rose-700' : 'btn-primary text-white hover:brightness-90'}`}
      >
        <PrimaryIcon className="h-4 w-4" aria-hidden="true" />
        <span className="hidden whitespace-nowrap sm:inline">{primaryLabel}</span>
      </button>}
    </div>
  );
}
