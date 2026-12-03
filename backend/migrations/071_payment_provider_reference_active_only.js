/**
 * Zahlungsdienstleister-Referenzen sind nur unter aktiven Buchungen eindeutig.
 * Nach „Rückgängig“ oder Storno (status = 'voided') kann dieselbe Zahlung erneut
 * importiert werden, etwa um einen falsch gewählten Steuersatz zu korrigieren.
 */
export const name = '071_payment_provider_reference_active_only';

export async function up(client) {
  await client.query('DROP INDEX IF EXISTS euer_payment_provider_reference_unique');
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS euer_payment_provider_reference_unique
    ON euer_entries (workspace_id, external_reference)
    WHERE external_reference LIKE 'psp:v1:%' AND status = 'active'`);
}

export async function down(client) {
  // Ein Zurückrollen ist nur möglich, solange keine Referenz doppelt (aktiv + storniert) vorkommt.
  await client.query('DROP INDEX IF EXISTS euer_payment_provider_reference_unique');
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS euer_payment_provider_reference_unique
    ON euer_entries (workspace_id, external_reference)
    WHERE external_reference LIKE 'psp:v1:%'`);
}
