/**
 * Gesellschafter einer GbR oder Personengesellschaft mit Gewinnanteil (SO-107).
 *
 * Liste aus { id, name, sharePercent, isSelf }; leer bei Einzelunternehmen.
 * Nummer 078, weil 077 im offenen EU-B2B-Zweig (SO-104) vergeben ist.
 */
export const name = '078_company_partners';

export async function up(client) {
  await client.query("ALTER TABLE company ADD COLUMN IF NOT EXISTS partners JSONB NOT NULL DEFAULT '[]'::jsonb");
}

export async function down(client) {
  await client.query('ALTER TABLE company DROP COLUMN IF EXISTS partners');
}
