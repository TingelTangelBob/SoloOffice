/**
 * Wechsel in einen kleineren Tarif zum nächsten Zeitraum (AGB 4.4, SO-98).
 *
 * Bei Stripe gilt der neue Preis ab der nächsten Rechnung. Bis zum Ende des schon
 * bezahlten Zeitraums gelten in der App weiter Name und Grenzen des bisherigen Tarifs.
 */
export const name = '077_workspace_billing_scheduled_downgrade';

export async function up(client) {
  await client.query('ALTER TABLE workspace_billing ADD COLUMN IF NOT EXISTS downgrade_from_plan_id TEXT');
  await client.query('ALTER TABLE workspace_billing ADD COLUMN IF NOT EXISTS downgrade_effective_at TIMESTAMPTZ');
}

export async function down(client) {
  await client.query('ALTER TABLE workspace_billing DROP COLUMN IF EXISTS downgrade_effective_at');
  await client.query('ALTER TABLE workspace_billing DROP COLUMN IF EXISTS downgrade_from_plan_id');
}
