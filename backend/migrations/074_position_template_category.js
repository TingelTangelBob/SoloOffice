/**
 * Kategorie der Positionsvorlagen: Dienstleistung (Festpreis), Produkt oder Material.
 * Stundensätze bleiben in hourly_rates und gehören in der Oberfläche zu den Dienstleistungen.
 * Bestehende Einträge waren bisher „Materialvorlagen“ und behalten deshalb 'material'.
 * Die Tabelle material_templates hat bereits Workspace-RLS (Migration 021); die Spalte ändert daran nichts.
 */
export const name = '074_position_template_category';

export async function up(client) {
  await client.query(`ALTER TABLE material_templates
    ADD COLUMN IF NOT EXISTS category VARCHAR(20) NOT NULL DEFAULT 'material'
    CHECK (category IN ('service','product','material'))`);
}

export async function down(client) {
  await client.query('ALTER TABLE material_templates DROP COLUMN IF EXISTS category');
}
