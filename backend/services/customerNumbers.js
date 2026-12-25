/**
 * Nächste freie Kundennummer, vierstellig mit führenden Nullen. Importierte Nummern können
 * Buchstaben enthalten („K-1001“) und werden übergangen. In einer Transaktion sperrt der
 * Aufruf den Zähler, damit gleichzeitige Bestellungen nicht dieselbe Nummer bekommen.
 */
export async function nextCustomerNumber(run, { lock = false } = {}) {
  if (lock) await run("SELECT pg_advisory_xact_lock(hashtextextended('solooffice:customer-number:' || COALESCE(current_setting('app.workspace_id', true), ''), 0))");
  const { rows } = await run("SELECT MAX(customer_number::bigint) AS last FROM customers WHERE customer_number ~ '^[0-9]{1,15}$'");
  return String(Number(rows[0]?.last || 0) + 1).padStart(4, '0');
}
