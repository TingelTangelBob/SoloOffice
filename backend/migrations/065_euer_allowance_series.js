/**
 * Pauschalen mit Rechenweg: Art und Berechnungsgrundlage an EÜR-Buchungen der
 * Kategorie „allowance“ sowie zeitanteilige Jahrespauschalen als Reihe, deren
 * Monatsanteile weiterhin als normale EÜR-Buchungen entstehen. Alle neuen
 * Spalten sind optional; bestehende Pauschalposten bleiben unverändert gültig.
 */
export const name = '065_euer_allowance_series';

const workspaceExpression = "NULLIF(current_setting('app.workspace_id', true), '')::uuid";
const euerKinds = "'home_office_day','work_room_flat','commute','business_trip_km','meals','custom'";

export async function up(client) {
  await client.query(`CREATE TABLE euer_allowance_series (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFAULT (${workspaceExpression}),
    tax_year SMALLINT NOT NULL CHECK (tax_year BETWEEN 2000 AND 2200),
    allowance_kind VARCHAR(40) NOT NULL CHECK (allowance_kind IN (${euerKinds})),
    description VARCHAR(255) NOT NULL,
    annual_amount NUMERIC(12,2) NOT NULL CHECK (annual_amount > 0),
    from_month SMALLINT NOT NULL CHECK (from_month BETWEEN 1 AND 12),
    to_month SMALLINT NOT NULL CHECK (to_month BETWEEN 1 AND 12),
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    cancelled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (from_month <= to_month)
  )`);
  await client.query('CREATE INDEX euer_allowance_series_workspace_year_idx ON euer_allowance_series(workspace_id, tax_year)');
  await client.query(`CREATE POLICY workspace_access_euer_allowance_series ON euer_allowance_series
    USING (workspace_id = ${workspaceExpression}) WITH CHECK (workspace_id = ${workspaceExpression})`);
  await client.query('ALTER TABLE euer_allowance_series ENABLE ROW LEVEL SECURITY');
  await client.query('ALTER TABLE euer_allowance_series FORCE ROW LEVEL SECURITY');

  await client.query(`ALTER TABLE euer_entries
    ADD COLUMN allowance_kind VARCHAR(40),
    ADD COLUMN allowance_method VARCHAR(20),
    ADD COLUMN allowance_series_id UUID,
    ADD COLUMN allowance_details JSONB`);
  await client.query(`ALTER TABLE euer_entries ADD CONSTRAINT euer_entries_allowance_kind_check
    CHECK (allowance_kind IS NULL OR allowance_kind IN (${euerKinds}))`);
  await client.query(`ALTER TABLE euer_entries ADD CONSTRAINT euer_entries_allowance_method_check
    CHECK (allowance_method IS NULL OR allowance_method IN ('time_proportional','per_unit','one_time'))`);
  // Rechenweg-Angaben gibt es nur an Pauschalposten; Reihen nur zeitanteilig.
  await client.query(`ALTER TABLE euer_entries ADD CONSTRAINT euer_entries_allowance_category_check
    CHECK ((allowance_kind IS NULL AND allowance_method IS NULL AND allowance_series_id IS NULL AND allowance_details IS NULL)
      OR (category = 'allowance' AND entry_type = 'expense'))`);
  await client.query(`ALTER TABLE euer_entries ADD CONSTRAINT euer_entries_allowance_series_method_check
    CHECK (allowance_series_id IS NULL OR allowance_method = 'time_proportional')`);
  // Ein Monatsanteil wird höchstens einmal aktiv gebucht (idempotentes Nachbuchen).
  await client.query(`CREATE UNIQUE INDEX euer_entries_allowance_series_month_idx
    ON euer_entries(workspace_id, allowance_series_id, entry_date)
    WHERE allowance_series_id IS NOT NULL AND status = 'active'`);
}

export async function down(client) {
  await client.query('DROP INDEX IF EXISTS euer_entries_allowance_series_month_idx');
  await client.query('ALTER TABLE euer_entries DROP CONSTRAINT IF EXISTS euer_entries_allowance_series_method_check');
  await client.query('ALTER TABLE euer_entries DROP CONSTRAINT IF EXISTS euer_entries_allowance_category_check');
  await client.query('ALTER TABLE euer_entries DROP CONSTRAINT IF EXISTS euer_entries_allowance_method_check');
  await client.query('ALTER TABLE euer_entries DROP CONSTRAINT IF EXISTS euer_entries_allowance_kind_check');
  await client.query(`ALTER TABLE euer_entries
    DROP COLUMN IF EXISTS allowance_details, DROP COLUMN IF EXISTS allowance_series_id,
    DROP COLUMN IF EXISTS allowance_method, DROP COLUMN IF EXISTS allowance_kind`);
  await client.query('DROP TABLE IF EXISTS euer_allowance_series');
}
