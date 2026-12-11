/**
 * Kostenlose Zeit ohne Abo nach dem Start des gehosteten Angebots (SO-92).
 *
 * Merkt sich, wie viele Erinnerungen vor ihrem Ende schon verschickt sind,
 * damit der stündliche Lauf keine doppelt schickt.
 */
export const name = '076_workspace_billing_free_period';

export async function up(client) {
  await client.query('ALTER TABLE workspace_billing ADD COLUMN IF NOT EXISTS free_reminder_stage SMALLINT NOT NULL DEFAULT 0');
}

export async function down(client) {
  await client.query('ALTER TABLE workspace_billing DROP COLUMN IF EXISTS free_reminder_stage');
}
