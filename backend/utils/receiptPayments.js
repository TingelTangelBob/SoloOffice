/**
 * Teilzahlungen zu Belegen.
 *
 * Ein Beleg kann durch mehrere aktive EÜR-Ausgaben (source_type = 'receipt') bezahlt werden,
 * zum Beispiel bei Ratenzahlung. Die Summe darf den Bruttobetrag des Belegs nicht übersteigen.
 * `receipts.linked_euer_entry_id` bleibt als Verweis auf die maßgebliche (erste) Buchung bestehen,
 * damit bestehende Auswertungen und Anzeigen weiter funktionieren.
 */

const roundCents = value => Math.round(Number(value) * 100) / 100;

/** Bruttobetrag eines Belegs aus den geprüften Belegdaten; null, wenn keiner erfasst ist. */
export function receiptGrossAmount(extractedData) {
  const raw = extractedData?.grossAmount;
  if (raw === null || raw === undefined || raw === '') return null;
  const gross = Number(raw);
  return Number.isFinite(gross) && gross >= 0 ? roundCents(gross) : null;
}

/**
 * Prüft, ob eine weitere Zahlung noch in den Beleg passt. Nur wenn der Beleg schon andere aktive
 * Zahlungen hat, wird begrenzt; eine einzelne Buchung behält ihr bisheriges Verhalten.
 * Gibt einen Fehlertext oder null zurück.
 */
export function receiptPaymentCapError({ gross, paid, amount }) {
  if (gross === null || !(paid > 0)) return null;
  const remaining = Math.max(0, roundCents(gross - paid));
  if (roundCents(paid + amount) > gross + 0.01) {
    return `Der Betrag überschreitet den offenen Belegbetrag von ${remaining.toFixed(2).replace('.', ',')} €.`;
  }
  return null;
}

/** Summe der aktiven Zahlungen eines Belegs, optional ohne eine bestimmte Buchung. */
export async function receiptPaidAmount(executor, receiptId, excludeEntryId = null) {
  const result = await executor(`
    SELECT COALESCE(SUM(amount), 0) AS amount
    FROM euer_entries
    WHERE source_type = 'receipt' AND source_id = $1 AND status = 'active'
      AND ($2::uuid IS NULL OR id <> $2::uuid)
  `, [receiptId, excludeEntryId]);
  return roundCents(result.rows[0]?.amount || 0);
}

/**
 * Hält den Verweis `linked_euer_entry_id` aktuell: Eine noch aktive Buchung bleibt erhalten
 * (auch eine Fixkosten-Buchung, die den Beleg verknüpft); sonst wird die früheste aktive
 * Belegzahlung eingetragen, ohne aktive Zahlung der Verweis gelöscht.
 */
export async function syncReceiptLink(executor, receiptId) {
  if (!receiptId) return;
  await executor(`
    UPDATE receipts r
    SET linked_euer_entry_id = COALESCE(
      (SELECT e.id FROM euer_entries e
        WHERE e.id = r.linked_euer_entry_id AND e.status = 'active'
          AND ((e.source_type = 'receipt' AND e.source_id = r.id) OR e.source_type = 'recurring_expense')),
      (SELECT e.id FROM euer_entries e
        WHERE e.source_type = 'receipt' AND e.source_id = r.id AND e.status = 'active'
        ORDER BY e.entry_date, e.created_at, e.id LIMIT 1)
    ), updated_at = NOW()
    WHERE r.id = $1
  `, [receiptId]);
}

/** Spaltenausdrücke für „bezahlt“ und „Anzahl Zahlungen“ in Beleg-Abfragen (Tabelle `receipts`). */
export const receiptPaymentColumns = `
  (SELECT COALESCE(SUM(pe.amount), 0) FROM euer_entries pe
    WHERE pe.source_type = 'receipt' AND pe.source_id = receipts.id AND pe.status = 'active') AS paid_amount,
  (SELECT COUNT(*) FROM euer_entries pc
    WHERE pc.source_type = 'receipt' AND pc.source_id = receipts.id AND pc.status = 'active') AS payment_count
`;
