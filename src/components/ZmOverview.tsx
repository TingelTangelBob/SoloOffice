import { useCallback, useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import type { ZmQuarter, ZmYear } from '../../backend/shared/vat/zm.js';
import { zmCsv } from '../../backend/shared/vat/zm.js';
import { financeApi } from '../services/financeApi';
import { downloadBlob } from '../utils/blobUtils';
import { vatAmountLabel, vatDateLabel } from '../utils/vatDisplay';
import { Notice } from './Notice';

const TYPE_LABEL: Record<string, string> = { S: 'Sonstige Leistung', L: 'Innergemeinschaftliche Lieferung', D: 'Dreiecksgeschäft' };
const euro = (amount: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(amount);

/**
 * Zusammenfassende Meldung (§ 18a UStG) je Quartal mit CSV für den Import im BZStOnline-Portal (SO-104).
 * Erscheint nur bei Regelbesteuerung; Kleinunternehmer melden nicht.
 */
export function ZmOverview({ year, workspaceId }: { year: number; workspaceId: string | null }) {
  const [data, setData] = useState<ZmYear | null>(null);
  const [error, setError] = useState('');
  const version = useRef(0);

  const load = useCallback(async () => {
    const current = ++version.current;
    if (!workspaceId) { setData(null); return; }
    try {
      const result = await financeApi.getZm(year);
      if (current === version.current) { setData(result); setError(''); }
    } catch (loadError) {
      if (current === version.current) { setData(null); setError(loadError instanceof Error ? loadError.message : 'Die Zusammenfassende Meldung konnte nicht geladen werden.'); }
    }
  }, [workspaceId, year]);

  useEffect(() => { void load(); return () => { version.current += 1; }; }, [load]);
  useEffect(() => {
    const refresh = () => { void load(); };
    window.addEventListener('solooffice-finance-changed', refresh);
    return () => window.removeEventListener('solooffice-finance-changed', refresh);
  }, [load]);

  if (error) return <Notice variant="warning">{error}</Notice>;
  if (!data || !data.applicable) return null;
  const active = data.quarters.filter(quarter => quarter.rows.length > 0 || quarter.problems.length > 0);

  const download = (quarter: ZmQuarter) => {
    downloadBlob(new Blob([zmCsv(quarter)], { type: 'text/csv;charset=utf-8' }), `ZM-${year}-Q${quarter.quarter}.csv`);
  };

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800" aria-labelledby="zm-heading">
      <h2 id="zm-heading" className="font-semibold text-gray-900 dark:text-gray-100">Zusammenfassende Meldung · {year}</h2>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
        Rechnungen an Unternehmen in anderen EU-Staaten meldest du je Quartal beim Bundeszentralamt für Steuern, auch bei kleinen Beträgen. Abgabe bis zum 25. nach Quartalsende.
      </p>
      {active.length === 0 ? (
        <p className="mt-3 text-sm text-gray-500">Für {year} gibt es keine Rechnungen an EU-Unternehmen mit Reverse Charge.</p>
      ) : (
        <div className="mt-3 space-y-4">
          {active.map(quarter => (
            <div key={quarter.key} className="border-t border-gray-100 pt-3 first:border-t-0 first:pt-0 dark:border-gray-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{quarter.label}</h3>
                  <p className="text-xs text-gray-500">Abgabe bis {vatDateLabel(quarter.dueDate)} · {quarter.invoiceCount} {quarter.invoiceCount === 1 ? 'Beleg' : 'Belege'}</p>
                </div>
                {quarter.rows.length > 0 && (
                  <button type="button" onClick={() => download(quarter)} className="btn-secondary inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm">
                    <Download className="h-4 w-4" aria-hidden="true" />CSV für das BZSt-Portal
                  </button>
                )}
              </div>
              {quarter.rows.length > 0 && (
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="table-head text-gray-500"><tr><th className="py-2 pr-3">USt-IdNr.</th><th className="py-2 pr-3">Kunde</th><th className="hidden py-2 pr-3 sm:table-cell">Art</th><th className="py-2 text-right">Summe</th></tr></thead>
                    <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                      {quarter.rows.map(row => (
                        <tr key={`${row.vatId}-${row.type}`}>
                          <td className="whitespace-nowrap py-2 pr-3 font-medium">{row.vatId}</td>
                          <td className="py-2 pr-3">{row.customerName || '–'}
                            {/* Auf schmalen Fenstern steht die Art beim Kunden, damit die Summe ohne Schieben sichtbar bleibt. */}
                            <span className="block text-xs text-gray-600 sm:hidden">{TYPE_LABEL[row.type] ?? row.type}</span>
                            <span className="block text-xs text-gray-500">{row.invoiceNumbers.join(', ')}</span></td>
                          <td className="hidden py-2 pr-3 sm:table-cell">{TYPE_LABEL[row.type] ?? row.type}</td>
                          <td className="whitespace-nowrap py-2 text-right font-medium" title={`Genau: ${vatAmountLabel(row.amountExact)}`}>{euro(row.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {quarter.problems.length > 0 && (
                <ul role="status" className="mt-2 list-disc space-y-1 rounded-lg border border-amber-200 bg-amber-50 py-2 pl-7 pr-3 text-sm text-amber-900">
                  {quarter.problems.map(problem => <li key={`${problem.invoiceId}-${problem.message}`}>{problem.invoiceNumber}: {problem.message}</li>)}
                </ul>
              )}
              {quarter.warnings.map(warning => <p key={warning} className="mt-2 text-xs text-amber-800">{warning}</p>)}
            </div>
          ))}
          <p className="text-xs text-gray-500">Beträge in vollen Euro. Die CSV lässt sich im BZStOnline-Portal unter „Zusammenfassende Meldung“ importieren (CSV-Version {data.csvVersion}). Bitte vor dem Absenden prüfen.</p>
        </div>
      )}
    </section>
  );
}
