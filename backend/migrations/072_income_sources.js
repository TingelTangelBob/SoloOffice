/**
 * Einnahmequellen je Workspace (z. B. „Webseiten für andere“, „Web-App“).
 * EÜR-Einnahmen können optional einer Quelle zugeordnet werden. Bestehende
 * Buchungen bleiben ohne Quelle gültig; die Zuordnung ist nur für Einnahmen gedacht.
 */
export const name = '072_income_sources';

const workspaceExpression = "NULLIF(current_setting('app.workspace_id', true), '')::uuid";

export async function up(client) {
  await client.query(`CREATE TABLE income_sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFAULT (${workspaceExpression}),
    name VARCHAR(120) NOT NULL CHECK (length(btrim(name)) > 0),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await client.query('CREATE UNIQUE INDEX income_sources_workspace_name_idx ON income_sources(workspace_id, lower(name))');
  await client.query(`CREATE POLICY workspace_access_income_sources ON income_sources
    USING (workspace_id = ${workspaceExpression}) WITH CHECK (workspace_id = ${workspaceExpression})`);
  await client.query('ALTER TABLE income_sources ENABLE ROW LEVEL SECURITY');
  await client.query('ALTER TABLE income_sources FORCE ROW LEVEL SECURITY');

  await client.query('ALTER TABLE euer_entries ADD COLUMN income_source_id UUID REFERENCES income_sources(id) ON DELETE SET NULL');
  await client.query('CREATE INDEX euer_entries_income_source_idx ON euer_entries(workspace_id, income_source_id) WHERE income_source_id IS NOT NULL');
}

export async function down(client) {
  await client.query('DROP INDEX IF EXISTS euer_entries_income_source_idx');
  await client.query('ALTER TABLE euer_entries DROP COLUMN IF EXISTS income_source_id');
  await client.query('DROP TABLE IF EXISTS income_sources');
}
