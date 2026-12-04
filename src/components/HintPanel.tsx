import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { ChevronDown, X } from 'lucide-react';

interface HintPanelProps {
  icon: LucideIcon;
  title: string;
  /** Anzahl offener Punkte, wird als kleine Zahl neben dem Titel gezeigt. */
  count?: number;
  /** Kurzer Erklärtext in der Kopfzeile. Ohne `children` steht er als Fließtext. */
  summary?: ReactNode;
  tone?: 'info' | 'warning';
  /** Mit `children` klappt das Feld auf; zu Beginn zu. */
  defaultOpen?: boolean;
  onDismiss?: () => void;
  /** Hauptaktion rechts neben dem Text, zum Beispiel ein Button mit Pfeil. Nur ohne aufklappbaren Inhalt. */
  action?: ReactNode;
  children?: ReactNode;
}

/**
 * Ruhiger, kompakter Hinweis für Aufgaben und Erklärungen am Seitenanfang.
 * Ersetzt große farbige Warnflächen: Farbe trägt nur das Symbol, der Inhalt
 * klappt bei Bedarf auf.
 */
export function HintPanel({ icon: Icon, title, count, summary, tone = 'info', defaultOpen = false, onDismiss, action, children }: HintPanelProps) {
  const head = (
    <>
      <Icon className="hint-panel-icon h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="hint-panel-title">{title}</span>
      {count !== undefined && <span className="hint-panel-count">{count}</span>}
      {summary && <span className={children ? 'hint-panel-summary' : 'hint-panel-text'}>{summary}</span>}
    </>
  );

  if (!children) {
    // Ohne aufklappbaren Inhalt: Titel oben, Text darunter, Schließen-Knopf rechts in fester Größe.
    return (
      <section className="hint-panel" data-tone={tone}>
        <div className="hint-panel-head hint-panel-head-static">
          <Icon className="hint-panel-icon mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="hint-panel-stack">
            <p className="flex items-center gap-2">
              <span className="hint-panel-title">{title}</span>
              {count !== undefined && <span className="hint-panel-count">{count}</span>}
            </p>
            {summary && <p className="hint-panel-text">{summary}</p>}
          </div>
          {action && <div className="ml-auto flex shrink-0 items-center self-center">{action}</div>}
          {onDismiss && (
            <button type="button" onClick={onDismiss} className="hint-panel-dismiss" aria-label="Hinweis schließen">
              <X className="h-4 w-4 shrink-0" aria-hidden="true" />
            </button>
          )}
        </div>
      </section>
    );
  }

  return (
    <details className="hint-panel group" data-tone={tone} open={defaultOpen}>
      <summary className="hint-panel-head hint-panel-toggle">
        {head}
        <ChevronDown className="ml-auto h-4 w-4 shrink-0 text-gray-500 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="hint-panel-body">{children}</div>
    </details>
  );
}
