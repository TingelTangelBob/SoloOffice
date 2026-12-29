/**
 * Konditionen, die der Betreiber je Workspace festlegt (SO-123): Tarif kostenlos
 * (auf Widerruf oder befristet) oder dauerhafter Rabatt. Gepflegt nur über das
 * BP-Dashboard. Wie `workspace_billing` steht die Tabelle außerhalb der
 * Workspace-RLS und gehört nicht ins Backup, damit sich niemand selbst
 * freischalten kann. Im Self-Hosting bleibt sie leer.
 */
export const name = '083_workspace_operator_terms';

export async function up(client) {
  await client.query(`CREATE TABLE IF NOT EXISTS workspace_operator_terms (
    workspace_id UUID PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    free BOOLEAN NOT NULL DEFAULT FALSE,
    free_until TIMESTAMPTZ,
    discount_percent INTEGER NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 99),
    previous_coupon VARCHAR(80),
    note VARCHAR(200),
    updated_by VARCHAR(120),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

export async function down(client) {
  await client.query('DROP TABLE IF EXISTS workspace_operator_terms');
}
