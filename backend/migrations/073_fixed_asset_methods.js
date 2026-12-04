/**
 * Abschreibungsmethode je Anlage: linear (§ 7 EStG), GWG (§ 6 Abs. 2 EStG),
 * Sammelposten (§ 6 Abs. 2a EStG) oder digitales Wirtschaftsgut (BMF-Schreiben).
 * Die Tabelle fixed_assets hat bereits Workspace-RLS (Migration 021); die neue Spalte ändert daran nichts.
 */
export const name = '073_fixed_asset_methods';

export async function up(client) {
  await client.query(`ALTER TABLE fixed_assets
    ADD COLUMN depreciation_method VARCHAR(20) NOT NULL DEFAULT 'linear'
    CHECK (depreciation_method IN ('linear','gwg','pool','digital'))`);
  // Verknüpfung mit der EÜR-Ausgabe des Kaufs: Der Kauf zählt dann nur über die AfA, nicht doppelt als Ausgabe.
  await client.query(`ALTER TABLE fixed_assets
    ADD COLUMN purchase_euer_entry_id UUID NULL REFERENCES euer_entries(id) ON DELETE SET NULL`);
  await client.query(`CREATE UNIQUE INDEX idx_fixed_assets_purchase_euer_entry
    ON fixed_assets (purchase_euer_entry_id) WHERE purchase_euer_entry_id IS NOT NULL`);
}

export async function down(client) {
  await client.query('DROP INDEX IF EXISTS idx_fixed_assets_purchase_euer_entry');
  await client.query('ALTER TABLE fixed_assets DROP COLUMN IF EXISTS purchase_euer_entry_id');
  await client.query('ALTER TABLE fixed_assets DROP COLUMN IF EXISTS depreciation_method');
}
