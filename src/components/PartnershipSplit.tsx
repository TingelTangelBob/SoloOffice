import { ArrowRight, Users } from 'lucide-react';
import type { ForecastResult } from '../types/finance';

type Partnership = NonNullable<ForecastResult['partnership']>;

const percent = (value: number | null) => value == null ? '–' : `${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 }).format(value)} %`;
const longDate = (value: string) => new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));

/** Gewinnverteilung und Erklärungspflichten einer GbR oder Personengesellschaft (SO-107). */
export function PartnershipSplit({ partnership, year, legalFormLabel, formatAmount, onOpenCompany }: {
  partnership: Partnership;
  year: number;
  legalFormLabel: string;
  formatAmount: (value: number) => string;
  onOpenCompany: () => void;
}) {
  return (
    <section aria-labelledby="partnership-split-title" className="mt-4 rounded-xl border border-gray-200 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Users className="h-5 w-5 shrink-0 text-primary-custom" aria-hidden="true" />
          <h3 id="partnership-split-title" className="font-semibold text-gray-900">Gewinnverteilung der {legalFormLabel}</h3>
        </div>
        <button type="button" onClick={onOpenCompany} className="action-button">{partnership.complete ? 'Gesellschafter bearbeiten' : 'Gesellschafter eintragen'} <ArrowRight className="h-4 w-4" /></button>
      </div>

      {partnership.complete ? (
        <div className="mt-3">
          <table className="w-full text-sm">
            <caption className="sr-only">Voraussichtlicher Gewinnanteil je Gesellschafter {year}</caption>
            <thead>
              <tr className="border-b border-gray-200 text-left text-xs text-gray-500">
                <th scope="col" className="py-2 pr-3 font-medium">Gesellschafter</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">Anteil</th>
                <th scope="col" className="py-2 text-right font-medium">Gewinnanteil</th>
              </tr>
            </thead>
            <tbody>
              {partnership.partners.map(partner => (
                <tr key={partner.id} className={`border-b border-gray-100 last:border-0 ${partner.isSelf ? 'font-medium text-gray-900' : 'text-gray-700'}`}>
                  <th scope="row" className="break-words py-2 pr-3 text-left font-normal">{partner.name}{partner.isSelf && <span className="ml-2 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">Sie</span>}</th>
                  <td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums">{percent(partner.sharePercent)}</td>
                  <td className="whitespace-nowrap py-2 text-right tabular-nums">{formatAmount(partner.profit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs leading-5 text-gray-600">
            Gewinnanteile nach der Jahresprognose. Einkommensteuer und Sozialbeiträge oben sind für Ihren Anteil von {percent(partnership.ownSharePercent)} geschätzt.
            {partnership.tradeTax > 0 && <> Die Gewerbesteuer von {formatAmount(partnership.tradeTax)} zahlt die Gesellschaft; sie ist oben vollständig enthalten.</>}
          </p>
        </div>
      ) : (
        <div className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
          <p>Die Gewinnverteilung ist noch unvollständig. Bis dahin rechnet die Schätzung so, als stünde Ihnen der ganze Gewinn zu.</p>
          <ul className="mt-1 list-disc pl-5">{partnership.problems.map(problem => <li key={problem}>{problem}</li>)}</ul>
        </div>
      )}

      <p className="mt-3 border-t border-gray-100 pt-3 text-xs leading-5 text-gray-600">
        Für {year} gibt die Gesellschaft eine Erklärung zur gesonderten und einheitlichen Feststellung ab, mit Anlage EÜR, Anlage FB und für jeden Gesellschafter einer Anlage FE.
        Ohne Steuerberatung ist sie bis {longDate(partnership.filingDeadline)} fällig. Ihren Anteil aus dem Feststellungsbescheid übernehmen Sie in Ihre eigene Einkommensteuererklärung.
        Umsatzsteuer und gegebenenfalls Gewerbesteuer erklärt die Gesellschaft selbst.
      </p>
    </section>
  );
}
