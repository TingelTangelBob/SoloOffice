/**
 * Private Posten nur für die Einkommensteuererklärung (z. B. Spenden,
 * Kinderbetreuung, § 35a). Sie sind bewusst getrennt von `euer_entries` und
 * fließen weder in EÜR-Summen noch in Exporte oder die USt-Auswertung.
 */
export const name = '063_income_tax_items';

const workspaceExpression = "NULLIF(current_setting('app.workspace_id', true), '')::uuid";

export async function up(client) {
  await client.query(`CREATE TABLE income_tax_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE DEFAULT (${workspaceExpression}),
    tax_year SMALLINT NOT NULL CHECK (tax_year BETWEEN 2000 AND 2200),
    item_kind VARCHAR(40) NOT NULL CHECK (item_kind IN ('provision','donations','church_tax','childcare','household_services','other_income_tax')),
    description VARCHAR(255) NOT NULL,
    amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
    paid_on DATE,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await client.query('CREATE INDEX income_tax_items_workspace_year_idx ON income_tax_items(workspace_id, tax_year)');
  await client.query(`CREATE POLICY workspace_access_income_tax_items ON income_tax_items
    USING (workspace_id = ${workspaceExpression}) WITH CHECK (workspace_id = ${workspaceExpression})`);
  await client.query('ALTER TABLE income_tax_items ENABLE ROW LEVEL SECURITY');
  await client.query('ALTER TABLE income_tax_items FORCE ROW LEVEL SECURITY');
}

export async function down(client) {
  await client.query('DROP TABLE IF EXISTS income_tax_items');
}
