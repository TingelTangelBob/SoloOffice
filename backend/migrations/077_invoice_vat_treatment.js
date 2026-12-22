/**
 * Steuerliche Behandlung von Rechnungen ohne deutsche Umsatzsteuer (SO-104).
 *
 * NULL bedeutet: aus dem Kundenland ableiten (bisherige Rechnungen behalten so
 * ihr Verhalten, solange der Kunde in Deutschland sitzt).
 */
export const name = '077_invoice_vat_treatment';

const VALUES = "'domestic_reverse_charge','eu_service','eu_goods','third_country','export_goods','exempt','zero_rate'";

export async function up(client) {
  await client.query('ALTER TABLE invoices ADD COLUMN IF NOT EXISTS vat_treatment VARCHAR(30)');
  await client.query('ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_vat_treatment_check');
  await client.query(`ALTER TABLE invoices ADD CONSTRAINT invoices_vat_treatment_check CHECK (vat_treatment IS NULL OR vat_treatment IN (${VALUES}))`);
}

export async function down(client) {
  await client.query('ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_vat_treatment_check');
  await client.query('ALTER TABLE invoices DROP COLUMN IF EXISTS vat_treatment');
}
